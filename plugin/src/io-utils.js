// 异步分块行窗口读取器：不一次性读入/切分大文件，不为跳过的行分配字符串。
// 按字节 \n (0x0A) 切行，UTF-8 多字节字符不会在 0x0A 处断开，因此跨块拼接后 toString('utf8') 无乱码。

const CHUNK_SIZE = 64 * 1024;
const NEWLINE = 0x0a;
const CR = 0x0d;

export async function readLineWindow(filePath, { offset = 0, limit = 200, totalLines, fsPromises }) {
  if (!fsPromises || typeof fsPromises.open !== 'function') {
    throw new Error('readLineWindow requires an async fs.promises implementation');
  }
  const off = Math.max(0, Math.floor(Number(offset) || 0));
  const lim = Math.min(1000, Math.max(1, Math.floor(Number(limit) || 200)));

  const fh = await fsPromises.open(filePath, 'r');
  try {
    const stat = await fh.stat();
    const fileSize = stat.size;
    if (fileSize === 0) {
      return { content: '', offset: off, limit: lim, totalLines: totalLines ?? 0, nextOffset: null, prevOffset: off > 0 ? Math.max(0, off - lim) : null };
    }

    const buf = Buffer.allocUnsafe(CHUNK_SIZE);
    const outLines = [];
    let curParts = null; // 仅收集目标窗口内当前行的 Buffer 片段
    let position = 0; // 文件级字节位置（下一次读取的起点）
    let lineIdx = 0; // 当前正在扫描的行号（0 起）
    let lineStartPos = 0; // 当前行在文件中的起始字节偏移
    let stoppedAtPos = fileSize; // 最后一行被返回后的下一行起点（用于精确判断 nextOffset）
    let stoppedEarly = false;

    while (position < fileSize && !stoppedEarly) {
      const { bytesRead } = await fh.read(buf, 0, CHUNK_SIZE, position);
      if (bytesRead <= 0) break;
      const view = buf.subarray(0, bytesRead); // 严格限制在本次有效字节内，绝不扫到复用缓冲区的旧残留
      const absBase = position; // view[0] 对应的文件偏移
      let scan = 0;

      while (scan < view.length) {
        const nlRel = view.indexOf(NEWLINE, scan);
        const endRel = nlRel === -1 ? view.length : nlRel;
        if (lineIdx >= off && outLines.length < lim) {
          if (!curParts) curParts = [];
          if (endRel > scan) curParts.push(Buffer.from(view.subarray(scan, endRel)));
        }
        if (nlRel !== -1) {
          if (lineIdx >= off && outLines.length < lim && curParts) {
            // 去掉 CRLF 的 CR
            const lineBuf = curParts.length === 1 ? curParts[0] : Buffer.concat(curParts);
            outLines.push(trimTrailingCr(lineBuf));
            curParts = null;
          } else {
            curParts = null;
          }
          lineIdx += 1;
          lineStartPos = absBase + nlRel + 1;
          scan = nlRel + 1;
          if (outLines.length >= lim) {
            stoppedAtPos = lineStartPos;
            stoppedEarly = true;
            break;
          }
        } else {
          break;
        }
      }

      position += bytesRead;
      // 若整段读完还没到换行，curParts 里保留的当前行片段留待下一块拼接
    }

    // 到达 EOF 时收尾最后一行（无末尾换行的情况）
    if (!stoppedEarly && lineStartPos < fileSize && lineIdx >= off && outLines.length < lim && curParts && curParts.length > 0) {
      outLines.push(trimTrailingCr(curParts.length === 1 ? curParts[0] : Buffer.concat(curParts)));
      lineIdx += 1;
      lineStartPos = fileSize;
    }
    if (!stoppedEarly) stoppedAtPos = fileSize;

    const content = outLines.map((b) => b.toString('utf8')).join('\n');
    const hasMoreByByte = stoppedAtPos < fileSize;
    // 元数据行数与字节位置交叉校验（若元数据行数更少则按字节位置为准，防止多翻一页空白）
    const nextByMeta = typeof totalLines === 'number' ? off + outLines.length < totalLines : hasMoreByByte;
    const nextOffset = hasMoreByByte && (typeof totalLines !== 'number' || nextByMeta) ? off + outLines.length : null;
    const resolvedTotal = typeof totalLines === 'number' ? totalLines : lineIdx;

    return {
      content,
      offset: off,
      limit: lim,
      totalLines: resolvedTotal,
      nextOffset: outLines.length > 0 ? nextOffset : null,
      prevOffset: off > 0 ? Math.max(0, off - lim) : null,
    };
  } finally {
    await fh.close();
  }
}

function trimTrailingCr(buf) {
  return buf.length > 0 && buf[buf.length - 1] === CR ? buf.subarray(0, buf.length - 1) : buf;
}
