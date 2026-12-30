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
