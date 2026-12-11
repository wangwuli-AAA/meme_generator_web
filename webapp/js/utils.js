const Utils = {
  debounce(fn, ms) {
    let timer;
    return function (...args) {
      clearTimeout(timer);
      timer = setTimeout(() => fn.apply(this, args), ms);
    };
  },

  formatBytes(bytes) {
    if (!Number.isFinite(bytes) || bytes < 0) return '';
    if (bytes < 1024) return `${bytes} B`;
    if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
    return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
  },

  async optimizeImageFile(file, maxDimension = 1024) {
    if (
      !file
      || !file.type.startsWith('image/')
      || file.type === 'image/gif'
      || file.type === 'image/svg+xml'
      || file.size < 300 * 1024
    ) {
      return { file, optimized: false };
    }

    let bitmap = null;
    try {
      if (typeof createImageBitmap === 'function') {
        bitmap = await createImageBitmap(file);
      } else {
        return { file, optimized: false };
      }

      const { width, height } = bitmap;
      const longest = Math.max(width, height);
      if (longest <= maxDimension && file.size <= 1.5 * 1024 * 1024) {
        return { file, optimized: false };
      }

      const scale = longest > maxDimension ? maxDimension / longest : 1;
      const targetWidth = Math.max(1, Math.round(width * scale));
      const targetHeight = Math.max(1, Math.round(height * scale));

      const canvas = document.createElement('canvas');
      canvas.width = targetWidth;
      canvas.height = targetHeight;
      const ctx = canvas.getContext('2d');
      if (!ctx) return { file, optimized: false };
      ctx.imageSmoothingEnabled = true;
      ctx.imageSmoothingQuality = 'high';
      ctx.drawImage(bitmap, 0, 0, targetWidth, targetHeight);

      const outputType = file.type === 'image/jpeg' ? 'image/jpeg' : 'image/png';
      const quality = outputType === 'image/jpeg' ? 0.88 : undefined;
      const blob = await new Promise((resolve) => canvas.toBlob(resolve, outputType, quality));
      canvas.width = 0;
      canvas.height = 0;

      if (!blob || blob.size >= file.size) {
        return { file, optimized: false };
      }
      const ext = outputType === 'image/jpeg' ? 'jpg' : 'png';
      const baseName = file.name.replace(/\.[^.]+$/, '') || 'image';
      const optimizedFile = new File([blob], `${baseName}.${ext}`, {
        type: outputType,
        lastModified: file.lastModified,
      });
      return { file: optimizedFile, optimized: true, originalSize: file.size };
    } catch {
      return { file, optimized: false };
    } finally {
      if (bitmap && typeof bitmap.close === 'function') {
        bitmap.close();
      }
    }
  },

  toast(message, type = 'info', duration = 3000) {
    const container = document.getElementById('toast-container');
    while (container.children.length >= 4) {
      container.firstElementChild.remove();
    }
    const el = document.createElement('div');
    el.className = `toast toast-${type}`;
    el.textContent = message;
    container.appendChild(el);
    setTimeout(() => {
      el.style.opacity = '0';
      el.style.transition = 'opacity 0.3s';
      setTimeout(() => el.remove(), 300);
    }, duration);
  },

  showLoading(show) {
    document.getElementById('loading').style.display = show ? 'flex' : 'none';
  },
};
