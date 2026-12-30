// 弹性文件下载器：多源顺序尝试、停滞超时、低速源自动切换、实时进度回调。
// 仅依赖注入的 fetchImpl / fsPromises，不写死超时总时长（大文件允许慢慢下，但不能卡死不动）。

export async function downloadWithFallback({
  sources, // [{ label, url, headers?, browserFallbackUrl? }] 或直接 [{label,url,headers}]
  destPath,
  onProgress,
  fetchImpl = globalThis.fetch.bind(globalThis),
  fsPromises,
  stallMs = 45000,
  minSpeedBps = 0, // 采样窗口后若平均速度低于此值且文件较大则换源；0 表示不启用低速换源
  lowSpeedGraceMs = 18000,
}) {
  if (!Array.isArray(sources) || sources.length === 0) throw new Error('downloadWithFallback 需要至少一个下载源');
  if (!fsPromises) throw new Error('downloadWithFallback 需要 fsPromises');

  const tmpPath = destPath + '.part';
  const errors = [];

  for (let idx = 0; idx < sources.length; idx++) {
    const src = sources[idx];
    const label = src.label || `源 ${idx + 1}`;
    onProgress?.({ phase: 'connecting', sourceLabel: label, sourceIndex: idx, sourcesCount: sources.length, received: 0, total: 0, speedBps: 0 });

    try {
      if (idx > 0) {
        try { await fsPromises.unlink(tmpPath); } catch { /* ignore */ }
      }
      await downloadSingle({
        src, label, tmpPath, fetchImpl, fsPromises, stallMs, minSpeedBps, lowSpeedGraceMs,
        onProgress: (p) => onProgress?.({ ...p, sourceLabel: label, sourceIndex: idx, sourcesCount: sources.length }),
      });
      try { await fsPromises.unlink(destPath); } catch { /* target may not exist */ }
      await fsPromises.rename(tmpPath, destPath);
      const st = await fsPromises.stat(destPath);
      return { path: destPath, bytes: st.size, sourceLabel: label };
    } catch (err) {
      try { await fsPromises.unlink(tmpPath); } catch { /* ignore */ }
      errors.push(`${label}: ${err?.message || String(err)}`);
      onProgress?.({ phase: 'source-failed', sourceLabel: label, message: `${label} 不可用或速度过慢，尝试下一个源…`, received: 0, total: 0, speedBps: 0, sourceIndex: idx, sourcesCount: sources.length });
    }
  }
  throw new Error(`所有下载源均失败 → ${errors.join('；')}`);
}

async function downloadSingle({ src, label, tmpPath, fetchImpl, fsPromises, stallMs, minSpeedBps, lowSpeedGraceMs, onProgress }) {
  const ctrl = new AbortController();
  let stallTimer = null;
  const resetStall = () => {
    if (stallTimer) clearTimeout(stallTimer);
    stallTimer = setTimeout(() => ctrl.abort(new Error(`下载停滞超过 ${Math.round(stallMs / 1000)}s 无数据`)), stallMs);
  };
  resetStall();

  let handle = null;
  try {
    const resp = await fetchImpl(src.url, {
      method: 'GET',
      headers: { 'User-Agent': 'Asuna-Workbench-Bootstrap/1.0', ...(src.headers || {}) },
      redirect: 'follow',
      signal: ctrl.signal,
    });
    if (!resp.ok) throw new Error(`HTTP ${resp.status}`);

    const total = Number(resp.headers?.get?.('content-length')) || Number(src.expectedBytes) || 0;
    handle = await fsPromises.open(tmpPath, 'w');
    let received = 0;
    const startTime = Date.now();
    let lastTick = 0;

    const writeChunk = async (buf) => {
      await handle.write(buf);
      received += buf.length;
      resetStall();
      const now = Date.now();
      if (now - lastTick > 300) {
        lastTick = now;
        const elapsedS = Math.max((now - startTime) / 1000, 0.001);
        const speedBps = received / elapsedS;
        onProgress({ phase: 'downloading', received, total, speedBps });
      }
    };

    if (resp.body && typeof resp.body[Symbol.asyncIterator] === 'function') {
      for await (const chunk of resp.body) {
        if (ctrl.signal.aborted) throw ctrl.signal.reason || new Error('下载已中止');
        await writeChunk(Buffer.from(chunk));

        // 低速换源检查：超过宽限期后整体均速仍过低则主动放弃换源
        if (minSpeedBps > 0 && Date.now() - startTime > lowSpeedGraceMs) {
          const avg = received / ((Date.now() - startTime) / 1000);
          if (avg < minSpeedBps) {
            throw new Error(`当前源速度过慢（${(avg / 1024).toFixed(0)} KB/s），自动切换源`);
          }
        }
      }
    } else {
      await writeChunk(Buffer.from(await resp.arrayBuffer()));
    }

    await handle.close();
    handle = null;
    resetStall();
    if (received <= 0) throw new Error('下载到 0 字节');
    return received;
  } finally {
    if (stallTimer) clearTimeout(stallTimer);
    if (handle) { try { await handle.close(); } catch { /* ignore */ } }
  }
}

// 多线程 HTTP Range 分段并发下载：用于单连接被 CDN 限速的大文件（如 500MB+ 的 Ghidra）。
// 探测不支持 206 或失败时抛错，由调用方回退到 downloadWithFallback。
export async function downloadParallelRanges({
  url, destPath, expectedBytes = 0, connections = 12, chunkSize = 8 * 1024 * 1024,
  fetchImpl = globalThis.fetch.bind(globalThis), fsPromises,
  onProgress, chunkTimeoutMs = 120000, maxRetriesPerChunk = 4, signal = null,
}) {
  if (!fsPromises) throw new Error('downloadParallelRanges 需要 fsPromises');
  if (signal?.aborted) throw new Error('任务已取消');
  const headersBase = { 'User-Agent': 'Asuna-Workbench-Bootstrap/1.0' };
  const probe = await fetchImpl(url, { method: 'GET', headers: { ...headersBase, Range: 'bytes=0-0' }, redirect: 'follow', signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(20000)]) : AbortSignal.timeout(20000) });
  if (probe.status !== 206) { try { await probe.body?.cancel?.(); } catch { /* ignore */ } throw new Error(`服务器不支持 Range 分段下载（HTTP ${probe.status}）`); }
  const cr = String(probe.headers?.get?.('content-range') || '');
  const m = /\/(\d+)\s*$/.exec(cr);
  const total = Number(m?.[1]) || expectedBytes;
  try { await probe.body?.cancel?.(); } catch { /* ignore */ }
  if (!total || total <= 0) throw new Error('无法获取文件总大小');

  const tmpPath = destPath + '.par.part';
  const totalChunks = Math.max(1, Math.ceil(total / chunkSize));
  const workerCount = Math.max(1, Math.min(connections, totalChunks));
  let nextIdx = 0, doneChunks = 0, received = 0, failed = false;
  const inFlight = new Map();
  const startTime = Date.now();
  let handle = null;
  const liveReceived = () => { let s = received; for (const v of inFlight.values()) s += v; return s; };

  const downloadOneChunk = async (idx) => {
    const start = idx * chunkSize;
    const end = Math.min(total - 1, start + chunkSize - 1);
    for (let attempt = 1; attempt <= maxRetriesPerChunk; attempt++) {
      if (signal?.aborted || failed) throw new Error('任务已取消');
      const ctrl = new AbortController();
      let timer = setTimeout(() => ctrl.abort(new Error('分块下载超时')), chunkTimeoutMs);
      try {
        const combined = signal && typeof AbortSignal.any === 'function' ? AbortSignal.any([signal, ctrl.signal]) : ctrl.signal;
        const resp = await fetchImpl(url, { method: 'GET', headers: { ...headersBase, Range: `bytes=${start}-${end}` }, redirect: 'follow', signal: combined });
        if (resp.status !== 206) throw new Error(`分块返回 HTTP ${resp.status}（期望 206）`);
        let len = 0;
        const parts = [];
        if (resp.body && typeof resp.body[Symbol.asyncIterator] === 'function') {
          for await (const c of resp.body) { const b = Buffer.from(c); parts.push(b); len += b.length; inFlight.set(idx, len); }
        } else { const b = Buffer.from(await resp.arrayBuffer()); parts.push(b); len = b.length; inFlight.set(idx, len); }
        clearTimeout(timer); timer = null;
        if (len !== end - start + 1) throw new Error(`分块长度不符（期望 ${end - start + 1}，实收 ${len}）`);
        const buf = Buffer.concat(parts);
        inFlight.delete(idx);
        await handle.write(buf, 0, buf.length, start);
        received += buf.length;
        doneChunks += 1;
        return;
      } catch (err) {
        inFlight.delete(idx);
        if (signal?.aborted) throw new Error('任务已取消');
        if (attempt === maxRetriesPerChunk || failed) throw new Error(`分块 ${idx} 下载失败：${err?.message || err}`);
        await new Promise((r) => setTimeout(r, 600 * attempt));
      } finally {
        if (timer) clearTimeout(timer);
      }
    }
  };

  try {
    handle = await fsPromises.open(tmpPath, 'w');
    const tickTimer = setInterval(() => {
      const now = Date.now();
      const elapsedS = Math.max((now - startTime) / 1000, 0.001);
      onProgress?.({ phase: 'downloading', received: liveReceived(), total, speedBps: liveReceived() / elapsedS, doneChunks, totalChunks, parallel: true });
    }, 400);
    try {
      const workers = Array.from({ length: workerCount }, async () => {
        while (nextIdx < totalChunks && !signal?.aborted && !failed) {
          const my = nextIdx++;
          try { await downloadOneChunk(my); } catch (e) { failed = true; throw e; }
        }
      });
      await Promise.all(workers);
    } finally {
      clearInterval(tickTimer);
    }
    await handle.close();
    handle = null;
    const st = await fsPromises.stat(tmpPath);
    if (st.size !== total) throw new Error(`并发下载总大小不符（期望 ${total}，实际 ${st.size}）`);
    try { await fsPromises.unlink(destPath); } catch { /* ignore */ }
    await fsPromises.rename(tmpPath, destPath);
    onProgress?.({ phase: 'done', received: total, total, speedBps: total / Math.max((Date.now() - startTime) / 1000, 0.001) });
    return { path: destPath, bytes: total, parallel: true, connections: workerCount };
  } catch (err) {
    if (handle) { try { await handle.close(); } catch { /* ignore */ } }
    try { await fsPromises.unlink(tmpPath); } catch { /* ignore */ }
    throw err;
  }
}
