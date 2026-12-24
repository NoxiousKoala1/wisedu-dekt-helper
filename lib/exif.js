// 纯前端零依赖工具：JPEG EXIF 拍摄时间解析 + 文件名时间识别 + SHA-256 + 8x8 dHash 查重
(function () {
  function pad2(n) {
    return String(n).padStart(2, "0");
  }

  function formatDate(y, mo, d) {
    const yy = Number(y), mm = Number(mo), dd = Number(d);
    if (yy < 2015 || yy > 2035 || mm < 1 || mm > 12 || dd < 1 || dd > 31) return null;
    return `${yy}-${pad2(mm)}-${pad2(dd)}`;
  }

  // 解析 JPEG EXIF (DateTimeOriginal 0x9003 / DateTime 0x0132)
  function parseJpegExifDate(buffer) {
    try {
      const view = new DataView(buffer);
      if (view.byteLength < 12 || view.getUint16(0, false) !== 0xffd8) return null;
      let offset = 2;
      while (offset < view.byteLength - 4) {
        if (view.getUint8(offset) !== 0xff) break;
        const marker = view.getUint8(offset + 1);
        offset += 2;
        if (marker === 0xda || marker === 0xd9) break;
        const segLen = view.getUint16(offset, false);
        if (marker === 0xe1 && segLen >= 10) {
          // Check "Exif\0\0"
          const exifHeader =
            String.fromCharCode(
              view.getUint8(offset + 2),
              view.getUint8(offset + 3),
              view.getUint8(offset + 4),
              view.getUint8(offset + 5)
            );
          if (exifHeader === "Exif") {
            const tiffStart = offset + 8;
            const endian = view.getUint16(tiffStart, false);
            const little = endian === 0x4949;
            if (!little && endian !== 0x4d4d) return null;
            const firstIFDOffset = view.getUint32(tiffStart + 4, little);
            const res = scanIfd(view, tiffStart, tiffStart + firstIFDOffset, little);
            if (res) return res;
          }
        }
        offset += segLen;
      }
    } catch (e) {
      return null;
    }
    return null;
  }

  function readAscii(view, pos, count) {
    let s = "";
    for (let i = 0; i < count && pos + i < view.byteLength; i++) {
      const c = view.getUint8(pos + i);
      if (c === 0) break;
      s += String.fromCharCode(c);
    }
    return s;
  }

  function parseExifDateStr(str) {
    const m = /^(\d{4}):(\d{2}):(\d{2})\s+\d{2}:\d{2}:\d{2}/.exec((str || "").trim());
    if (!m) return null;
    return formatDate(m[1], m[2], m[3]);
  }

  function scanIfd(view, tiffStart, dirStart, little) {
    if (dirStart + 2 > view.byteLength) return null;
    const entries = view.getUint16(dirStart, little);
    let dtOriginal = null;
    let dtAny = null;
    let exifIfdOffset = null;

    for (let i = 0; i < entries; i++) {
      const entry = dirStart + 2 + i * 12;
      if (entry + 12 > view.byteLength) break;
      const tag = view.getUint16(entry, little);
      const type = view.getUint16(entry + 2, little);
      const count = view.getUint32(entry + 4, little);
      if (tag === 0x8769) {
        exifIfdOffset = view.getUint32(entry + 8, little);
      } else if ((tag === 0x9003 || tag === 0x9004 || tag === 0x0132) && type === 2) {
        const valPos = count > 4 ? tiffStart + view.getUint32(entry + 8, little) : entry + 8;
        const parsed = parseExifDateStr(readAscii(view, valPos, count));
        if (parsed) {
          if (tag === 0x9003) dtOriginal = parsed;
          else if (!dtAny) dtAny = parsed;
        }
      }
    }

    if (exifIfdOffset) {
      const subDir = tiffStart + exifIfdOffset;
      if (subDir + 2 <= view.byteLength) {
        const subEntries = view.getUint16(subDir, little);
        for (let i = 0; i < subEntries; i++) {
          const entry = subDir + 2 + i * 12;
          if (entry + 12 > view.byteLength) break;
          const tag = view.getUint16(entry, little);
          const type = view.getUint16(entry + 2, little);
          const count = view.getUint32(entry + 4, little);
          if ((tag === 0x9003 || tag === 0x9004) && type === 2) {
            const valPos = count > 4 ? tiffStart + view.getUint32(entry + 8, little) : entry + 8;
            const parsed = parseExifDateStr(readAscii(view, valPos, count));
            if (parsed) return parsed;
          }
        }
      }
    }
    return dtOriginal || dtAny;
  }

  // 从文件名提取日期（兼容 微信图片_20251114193112_...、IMG_20251120_...、2025-11-20 等）
  function parseFilenameDate(filename) {
    const name = filename || "";
    let m = /(20\d{2})(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})/.exec(name);
    if (m) return formatDate(m[1], m[2], m[3]);
    m = /(20\d{2})[-_.](\d{2})[-_.](\d{2})/.exec(name);
    if (m) return formatDate(m[1], m[2], m[3]);
    m = /(?<!\d)(20\d{2})(\d{2})(\d{2})(?!\d)/.exec(name);
    if (m) return formatDate(m[1], m[2], m[3]);
    return null;
  }

  async function sha256Hex(buffer) {
    const hashBuf = await crypto.subtle.digest("SHA-256", buffer);
    return Array.from(new Uint8Array(hashBuf))
      .map((b) => b.toString(16).padStart(2, "0"))
      .join("")
      .slice(0, 16);
  }

  // 简易 8x8 dHash 感知哈希，识别截图/压缩重复图
  function computeDHash(imgEl) {
    try {
      const w = 9, h = 8;
      const canvas = document.createElement("canvas");
      canvas.width = w;
      canvas.height = h;
      const ctx = canvas.getContext("2d", { willReadFrequently: true });
      ctx.drawImage(imgEl, 0, 0, w, h);
      const data = ctx.getImageData(0, 0, w, h).data;
      const gray = [];
      for (let i = 0; i < w * h; i++) {
        const idx = i * 4;
        gray.push(0.299 * data[idx] + 0.587 * data[idx + 1] + 0.114 * data[idx + 2]);
      }
      let bits = "";
      for (let r = 0; r < h; r++) {
        for (let c = 0; c < w - 1; c++) {
          bits += gray[r * w + c] > gray[r * w + c + 1] ? "1" : "0";
        }
      }
      return bits;
    } catch (e) {
      return null;
    }
  }

  function hamming(a, b) {
    if (!a || !b || a.length !== b.length) return 999;
    let d = 0;
    for (let i = 0; i < a.length; i++) {
      if (a[i] !== b[i]) d++;
    }
    return d;
  }

  function fileToDataUrl(file) {
    return new Promise((resolve, reject) => {
      const fr = new FileReader();
      fr.onload = () => resolve(fr.result);
      fr.onerror = () => reject(fr.error);
      fr.readAsDataURL(file);
    });
  }

  // 压缩生成用于 AI 视觉识别的缩略 DataURL（降低 token 与上传体积）
  function imageToAiDataUrl(imgEl, maxSide = 1280, quality = 0.82) {
    const scale = Math.min(1, maxSide / Math.max(imgEl.naturalWidth || 1, imgEl.naturalHeight || 1));
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.round((imgEl.naturalWidth || 800) * scale));
    canvas.height = Math.max(1, Math.round((imgEl.naturalHeight || 600) * scale));
    const ctx = canvas.getContext("2d");
    ctx.drawImage(imgEl, 0, 0, canvas.width, canvas.height);
    return canvas.toDataURL("image/jpeg", quality);
  }

  function loadImage(dataUrl) {
    return new Promise((resolve, reject) => {
      const img = new Image();
      img.onload = () => resolve(img);
      img.onerror = (e) => reject(e);
      img.src = dataUrl;
    });
  }

  window.DEKT_MEDIA = {
    parseJpegExifDate,
    parseFilenameDate,
    sha256Hex,
    computeDHash,
    hamming,
    fileToDataUrl,
    imageToAiDataUrl,
    loadImage,
    formatDate
  };
})();
