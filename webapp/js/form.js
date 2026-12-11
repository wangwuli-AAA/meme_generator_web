const Form = {
  currentMeme: null,
  currentBlob: null,
  currentResultUrl: null,
  loadController: null,
  resultController: null,
  loadRequestId: 0,
  resultRequestId: 0,
  editorVersion: 0,
  slotFiles: [],
  lastUploadedFiles: [],

  elements: {
    section: null,
    emptyState: null,
    title: null,
    close: null,
    imageGroup: null,
    imageCount: null,
    imageArea: null,
    btnReuseImages: null,
    textGroup: null,
    textCount: null,
    textInputs: null,
    argsGroup: null,
    argsInputs: null,
    btnPreview: null,
    btnGenerate: null,
    btnCopy: null,
    btnDownload: null,
    resultArea: null,
    resultImage: null,
    generationStatus: null,
  },

  init() {
    this.elements.section = document.getElementById('meme-form-section');
    this.elements.emptyState = document.getElementById('editor-empty-state');
    this.elements.title = document.getElementById('form-title');
    this.elements.close = document.getElementById('form-close');
    this.elements.imageGroup = document.getElementById('image-group');
    this.elements.imageCount = document.getElementById('image-count');
    this.elements.imageArea = document.getElementById('image-upload-area');
    this.elements.btnReuseImages = document.getElementById('btn-reuse-images');
    this.elements.textGroup = document.getElementById('text-group');
    this.elements.textCount = document.getElementById('text-count');
    this.elements.textInputs = document.getElementById('text-inputs');
    this.elements.argsGroup = document.getElementById('args-group');
    this.elements.argsInputs = document.getElementById('args-inputs');
    this.elements.btnPreview = document.getElementById('btn-preview');
    this.elements.btnGenerate = document.getElementById('btn-generate');
    this.elements.btnCopy = document.getElementById('btn-copy');
    this.elements.btnDownload = document.getElementById('btn-download');
    this.elements.resultArea = document.getElementById('result-area');
    this.elements.resultImage = document.getElementById('result-image');
    this.elements.generationStatus = document.getElementById('generation-status');

    this.elements.close.addEventListener('click', () => this.close());
    this.elements.btnPreview.addEventListener('click', () => this.preview());
    this.elements.btnGenerate.addEventListener('click', () => this.generate());
    this.elements.btnCopy.addEventListener('click', () => this.copyResult());
    this.elements.btnDownload.addEventListener('click', () => this.download());
    if (this.elements.btnReuseImages) {
      this.elements.btnReuseImages.addEventListener('click', () => this.reuseLastImages());
    }

    document.addEventListener('paste', (event) => this.onPaste(event));
  },

  async loadMeme(key) {
    const requestId = ++this.loadRequestId;
    if (this.loadController) {
      this.loadController.abort();
    }
    this.loadController = new AbortController();
    this.resetEditor();
    try {
      const info = await API.getMemeInfo(key, this.loadController.signal);
      if (requestId !== this.loadRequestId) return;
      this.currentMeme = info;
      this.render(info);
      this.elements.section.classList.remove('is-empty');
      const firstInput = this.elements.section.querySelector('textarea, input:not([type="file"]), select');
      if (firstInput) firstInput.focus();
      if (window.matchMedia('(max-width: 768px)').matches) {
        this.elements.section.scrollIntoView({ behavior: 'smooth', block: 'start' });
      }
    } catch (e) {
      if (e.name === 'AbortError') return;
      if (requestId !== this.loadRequestId) return;
      Utils.toast('加载表情信息失败: ' + e.message, 'error');
    }
  },

  resetEditor() {
    this.editorVersion++;
    this.resultRequestId++;
    this.currentMeme = null;
    this.slotFiles = [];
    if (this.resultController) {
      this.resultController.abort();
      this.resultController = null;
    }
    this.revokeImagePreviews();
    this.clearResult();

    this.elements.imageArea.innerHTML = '';
    this.elements.textInputs.innerHTML = '';
    this.elements.argsInputs.innerHTML = '';
    this.elements.imageGroup.style.display = 'none';
    this.elements.textGroup.style.display = 'none';
    this.elements.argsGroup.style.display = 'none';
    this.elements.resultArea.style.display = 'none';
    this.elements.btnPreview.disabled = false;
    this.elements.btnGenerate.disabled = false;
    this.elements.btnCopy.disabled = true;
    this.elements.btnDownload.disabled = true;
    if (this.elements.btnReuseImages) this.elements.btnReuseImages.hidden = true;
    this.setGenerationStatus('');
    this.elements.section.classList.add('is-empty');
  },

  clearResult() {
    this.currentBlob = null;
    if (this.currentResultUrl) {
      URL.revokeObjectURL(this.currentResultUrl);
      this.currentResultUrl = null;
    }
    this.elements.resultImage.onload = null;
    this.elements.resultImage.onerror = null;
    this.elements.resultImage.removeAttribute('src');
    this.elements.resultArea.style.display = 'none';
    this.elements.btnCopy.disabled = true;
    this.elements.btnDownload.disabled = true;
  },

  revokeImagePreviews() {
    this.elements.imageArea.querySelectorAll('.image-slot').forEach((slot) => {
      if (slot.dataset.previewUrl) {
        URL.revokeObjectURL(slot.dataset.previewUrl);
        delete slot.dataset.previewUrl;
      }
    });
  },

  setGenerationStatus(message) {
    if (this.elements.generationStatus) {
      this.elements.generationStatus.textContent = message;
    }
  },

  render(info) {
    this.elements.title.textContent = info.key + ' — ' + info.keywords.join('/');

    // Images
    const { min_images, max_images } = info.params_type;
    if (max_images > 0) {
      this.elements.imageGroup.style.display = 'block';
      this.elements.imageCount.textContent = min_images === max_images
        ? `需要 ${min_images} 张`
        : `需要 ${min_images} ~ ${max_images} 张`;
      this.renderImageSlots(max_images);
    } else {
      this.elements.imageGroup.style.display = 'none';
      this.elements.imageArea.innerHTML = '';
    }

    // Texts
    const { min_texts, max_texts, default_texts } = info.params_type;
    if (max_texts > 0) {
      this.elements.textGroup.style.display = 'block';
      this.elements.textCount.textContent = min_texts === max_texts
        ? `需要 ${min_texts} 段`
        : `需要 ${min_texts} ~ ${max_texts} 段`;
      this.renderTextInputs(max_texts, default_texts);
    } else {
      this.elements.textGroup.style.display = 'none';
      this.elements.textInputs.innerHTML = '';
    }

    // Args
    if (info.params_type.args_type) {
      this.elements.argsGroup.style.display = 'block';
      this.renderArgsInputs(info.params_type.args_type);
    } else {
      this.elements.argsGroup.style.display = 'none';
      this.elements.argsInputs.innerHTML = '';
    }
  },

  renderImageSlots(count) {
    const area = this.elements.imageArea;
    area.innerHTML = '';
    this.slotFiles = new Array(count).fill(null);
    for (let i = 0; i < count; i++) {
      const slot = document.createElement('div');
      slot.className = 'image-slot';
      slot.dataset.index = i;
      this.renderEmptySlotContent(slot, i);

      // Drag & drop (bound once on slot; uses slotFiles instead of stale input reference)
      slot.addEventListener('dragover', (e) => {
        e.preventDefault();
        slot.classList.add('is-dragover');
      });
      slot.addEventListener('dragleave', () => {
        slot.classList.remove('is-dragover');
      });
      slot.addEventListener('drop', (e) => {
        e.preventDefault();
        slot.classList.remove('is-dragover');
        const files = Array.from(e.dataTransfer.files || []).filter((f) => f.type.startsWith('image/'));
        if (files.length) {
          this.assignFilesStartingAt(i, files);
        } else if (e.dataTransfer.files && e.dataTransfer.files.length) {
          Utils.toast('请选择图片文件', 'error');
        }
      });

      area.appendChild(slot);
    }
    this.updateReuseButton();
  },

  renderEmptySlotContent(slot, index) {
    slot.classList.remove('has-image');
    slot.innerHTML = `
      <div class="image-slot-placeholder">+</div>
      <div class="image-slot-label">图片 ${index + 1}</div>
      <input type="file" accept="image/*" multiple>
    `;
    const input = slot.querySelector('input');
    input.addEventListener('change', (e) => {
      const files = Array.from(e.target.files || []);
      if (files.length) this.assignFilesStartingAt(index, files);
      e.target.value = '';
    });
  },

  updateReuseButton() {
    if (!this.elements.btnReuseImages) return;
    const hasSlots = this.slotFiles.length > 0;
    const hasLast = this.lastUploadedFiles.length > 0;
    const allEmpty = this.slotFiles.every((f) => !f);
    this.elements.btnReuseImages.hidden = !(hasSlots && hasLast && allEmpty);
  },

  async reuseLastImages() {
    if (!this.lastUploadedFiles.length || !this.slotFiles.length) return;
    const count = Math.min(this.lastUploadedFiles.length, this.slotFiles.length);
    for (let i = 0; i < count; i++) {
      await this.setSlotFile(i, this.lastUploadedFiles[i], { skipOptimize: true });
    }
    Utils.toast(`已复用上次的 ${count} 张图片`, 'info', 1800);
  },

  async assignFilesStartingAt(startIndex, files) {
    const maxSlots = this.slotFiles.length;
    for (let offset = 0; offset < files.length && startIndex + offset < maxSlots; offset++) {
      await this.setSlotFile(startIndex + offset, files[offset]);
    }
  },

  async onPaste(event) {
    if (!this.currentMeme || this.currentMeme.params_type.max_images <= 0) return;
    const items = event.clipboardData && event.clipboardData.items;
    if (!items) return;
    const imageFiles = [];
    for (const item of items) {
      if (item.kind === 'file' && item.type.startsWith('image/')) {
        const file = item.getAsFile();
        if (file) imageFiles.push(file);
      }
    }
    if (!imageFiles.length) return;
    event.preventDefault();
    let targetIndex = this.slotFiles.findIndex((f) => !f);
    if (targetIndex === -1) targetIndex = this.slotFiles.length - 1;
    await this.assignFilesStartingAt(targetIndex, imageFiles);
    Utils.toast(`已粘贴 ${Math.min(imageFiles.length, this.slotFiles.length - targetIndex)} 张图片`, 'info', 1800);
  },

  async setSlotFile(index, rawFile, { skipOptimize = false } = {}) {
    const slot = this.elements.imageArea.querySelector(`.image-slot[data-index="${index}"]`);
    if (!slot || !rawFile) return;
    if (!rawFile.type.startsWith('image/')) {
      Utils.toast('请选择图片文件', 'error');
      return;
    }
    if (rawFile.size > 20 * 1024 * 1024) {
      Utils.toast('图片不能超过 20 MB', 'error');
      return;
    }

    const editorVersion = this.editorVersion;
    const readRequestId = String((Number(slot.dataset.readRequestId) || 0) + 1);
    slot.dataset.readRequestId = readRequestId;

    let finalFile = rawFile;
    if (!skipOptimize) {
      const result = await Utils.optimizeImageFile(rawFile);
      if (
        editorVersion !== this.editorVersion
        || slot.dataset.readRequestId !== readRequestId
      ) return;
      finalFile = result.file;
      if (result.optimized) {
        Utils.toast(
          `已自动压缩图片 (${Utils.formatBytes(result.originalSize)} → ${Utils.formatBytes(finalFile.size)})`,
          'info',
          2200,
        );
      }
    }

    this.slotFiles[index] = finalFile;
    this.lastUploadedFiles = this.slotFiles.filter(Boolean);

    if (slot.dataset.previewUrl) URL.revokeObjectURL(slot.dataset.previewUrl);
    const previewUrl = URL.createObjectURL(finalFile);
    slot.dataset.previewUrl = previewUrl;
    slot.classList.add('has-image');
    slot.innerHTML = '';

    const image = document.createElement('img');
    image.src = previewUrl;
    image.alt = '已选择的图片预览';
    const removeButton = document.createElement('button');
    removeButton.className = 'image-slot-remove';
    removeButton.type = 'button';
    removeButton.title = '移除图片';
    removeButton.setAttribute('aria-label', '移除图片');
    removeButton.innerHTML = '&times;';
    const replacementInput = document.createElement('input');
    replacementInput.type = 'file';
    replacementInput.accept = 'image/*';
    replacementInput.multiple = true;
    slot.appendChild(image);
    slot.appendChild(removeButton);
    slot.appendChild(replacementInput);

    replacementInput.addEventListener('change', (ev2) => {
      const files = Array.from(ev2.target.files || []);
      if (files.length) this.assignFilesStartingAt(index, files);
      ev2.target.value = '';
    });
    removeButton.addEventListener('click', (ev3) => {
      ev3.stopPropagation();
      this.clearSlot(slot);
    });
    this.updateReuseButton();
  },

  clearSlot(slot) {
    const index = Number.parseInt(slot.dataset.index, 10);
    slot.dataset.readRequestId = String((Number(slot.dataset.readRequestId) || 0) + 1);
    if (Number.isInteger(index) && index >= 0 && index < this.slotFiles.length) {
      this.slotFiles[index] = null;
    }
    if (slot.dataset.previewUrl) {
      URL.revokeObjectURL(slot.dataset.previewUrl);
      delete slot.dataset.previewUrl;
    }
    this.renderEmptySlotContent(slot, index);
    this.updateReuseButton();
  },

  renderTextInputs(count, defaults) {
    const container = this.elements.textInputs;
    container.innerHTML = '';
    for (let i = 0; i < count; i++) {
      const row = document.createElement('div');
      row.className = 'text-input-row';
      const input = document.createElement('textarea');
      input.placeholder = `文字 ${i + 1}`;
      input.dataset.textIndex = i;
      input.rows = defaults && defaults[i] && defaults[i].includes('\n') ? 3 : 1;
      if (defaults && defaults[i]) input.value = defaults[i];
      row.appendChild(input);
      container.appendChild(row);
    }
  },

  renderArgsInputs(argsType) {
    const container = this.elements.argsInputs;
    container.innerHTML = '';

    const properties = argsType.args_model && argsType.args_model.properties;
    const fields = properties
      ? Object.entries(properties).filter(([name]) => name !== 'user_infos')
      : [];

    if (fields.length > 0) {
      const enumLabels = {};
      for (const opt of argsType.parser_options || []) {
        if (!opt.action || typeof opt.action.value !== 'string') continue;
        const alias = opt.names.find((name) => !name.startsWith('-'));
        enumLabels[opt.action.value] = alias || opt.help_text || opt.action.value;
      }
      for (const [name, schema] of fields) {
        this.renderSchemaField(container, name, schema, enumLabels);
      }
      return;
    }

    // Compatibility fallback for extensions without a JSON schema.
    for (const opt of argsType.parser_options || []) {
      this.renderParserOption(container, opt);
    }
  },

  renderParserOption(container, opt) {
    const arg = opt.args && opt.args[0];
    const argName = opt.dest
      || (arg && arg.name)
      || (opt.names.find((name) => name.startsWith('--')) || opt.names[0]).replace(/^-+/, '');
    const row = document.createElement('div');
    row.className = 'args-row';

    const label = document.createElement('label');
    label.textContent = opt.help_text || opt.names.join('/');
    row.appendChild(label);

    if (opt.action && opt.action.value === true) {
      const input = document.createElement('input');
      input.type = 'checkbox';
      input.dataset.argName = argName;
      input.dataset.argType = 'bool';
      if (opt.default === true) input.checked = true;
      row.appendChild(input);
    } else if (arg && arg.value === 'float') {
      const input = document.createElement('input');
      input.type = 'number';
      input.step = 'any';
      input.dataset.argName = argName;
      input.dataset.argType = 'float';
      if (opt.default !== undefined && opt.default !== null) input.value = opt.default;
      row.appendChild(input);
    } else if (arg && arg.value === 'int') {
      const input = document.createElement('input');
      input.type = 'number';
      input.step = '1';
      input.dataset.argName = argName;
      input.dataset.argType = 'int';
      if (opt.default !== undefined && opt.default !== null) input.value = opt.default;
      row.appendChild(input);
    } else {
      const input = document.createElement('input');
      input.type = 'text';
      input.dataset.argName = argName;
      input.dataset.argType = 'str';
      if (opt.default !== undefined && opt.default !== null) input.value = opt.default;
      row.appendChild(input);
    }

    container.appendChild(row);
  },

  renderSchemaField(container, name, schema, enumLabels = {}) {
    const row = document.createElement('div');
    row.className = 'args-row';

    const label = document.createElement('label');
    label.textContent = schema.description || schema.title || name;
    row.appendChild(label);

    if (Array.isArray(schema.enum)) {
      const select = document.createElement('select');
      select.dataset.argName = name;
      select.dataset.argType = 'str';
      for (const value of schema.enum) {
        const option = document.createElement('option');
        option.value = value;
        option.textContent = enumLabels[value] || value;
        option.selected = value === schema.default;
        select.appendChild(option);
      }
      row.appendChild(select);
    } else if (schema.type === 'boolean') {
      const input = document.createElement('input');
      input.type = 'checkbox';
      input.dataset.argName = name;
      input.dataset.argType = 'bool';
      if (schema.default) input.checked = true;
      row.appendChild(input);
    } else if (schema.type === 'integer') {
      const input = document.createElement('input');
      input.type = 'number';
      input.step = '1';
      if (schema.minimum !== undefined) input.min = schema.minimum;
      if (schema.maximum !== undefined) input.max = schema.maximum;
      input.dataset.argName = name;
      input.dataset.argType = 'int';
      if (schema.default !== undefined) input.value = schema.default;
      row.appendChild(input);
    } else if (schema.type === 'number') {
      const input = document.createElement('input');
      input.type = 'number';
      input.step = 'any';
      if (schema.minimum !== undefined) input.min = schema.minimum;
      if (schema.maximum !== undefined) input.max = schema.maximum;
      input.dataset.argName = name;
      input.dataset.argType = 'float';
      if (schema.default !== undefined) input.value = schema.default;
      row.appendChild(input);
    } else {
      const input = document.createElement('input');
      input.type = 'text';
      input.dataset.argName = name;
      input.dataset.argType = 'str';
      if (schema.default !== undefined) input.value = schema.default;
      row.appendChild(input);
    }

    container.appendChild(row);
  },

  collectFormData() {
    if (!this.currentMeme) return null;
    const info = this.currentMeme;
    const fd = new FormData();

    // Images
    for (const file of this.slotFiles) {
      if (file) {
        fd.append('images', file);
      }
    }

    // Texts
    const textInputs = this.elements.textInputs.querySelectorAll('[data-text-index]');
    const texts = [];
    for (const input of textInputs) {
      if (input.value.trim()) texts.push(input.value.trim());
    }
    for (const text of texts) {
      fd.append('texts', text);
    }
    if (textInputs.length > 0 && texts.length === 0) {
      fd.append('texts', '');
    }

    // Args
    const argsRows = this.elements.argsInputs.querySelectorAll('.args-row [data-arg-name]');
    const args = {};
    for (const el of argsRows) {
      const name = el.dataset.argName;
      const type = el.dataset.argType;
      if (type === 'bool') {
        args[name] = el.checked;
      } else if (type === 'int') {
        if (el.value === '') continue;
        if (!el.checkValidity()) throw new Error(`${name} 参数无效`);
        args[name] = Number.parseInt(el.value, 10);
      } else if (type === 'float') {
        if (el.value === '') continue;
        if (!el.checkValidity()) throw new Error(`${name} 参数无效`);
        args[name] = Number.parseFloat(el.value);
      } else {
        args[name] = el.value;
      }
    }
    if (Object.keys(args).length > 0) {
      fd.append('args', JSON.stringify(args));
    }

    return fd;
  },

  preview() {
    if (!this.currentMeme) return;
    const info = this.currentMeme;
    const requestId = ++this.resultRequestId;
    this.clearResult();
    this.elements.btnPreview.disabled = true;
    this.elements.btnGenerate.disabled = true;
    this.setGenerationStatus('正在加载预览…');

    const img = this.elements.resultImage;
    img.onload = () => {
      if (requestId !== this.resultRequestId || this.currentMeme !== info) return;
      this.elements.resultArea.style.display = 'block';
      this.setGenerationStatus(`模板示例预览 (${img.naturalWidth}×${img.naturalHeight})`);
      this.elements.btnPreview.disabled = false;
      this.elements.btnGenerate.disabled = false;
    };
    img.onerror = () => {
      if (requestId !== this.resultRequestId || this.currentMeme !== info) return;
      Utils.toast('预览加载失败', 'error');
      this.setGenerationStatus('预览加载失败');
      this.elements.btnPreview.disabled = false;
      this.elements.btnGenerate.disabled = false;
    };
    img.src = API.getPreviewUrl(info.key);
  },

  async generate() {
    if (!this.currentMeme) return;
    const info = this.currentMeme;

    // Validate minimum images
    const imagePresence = this.slotFiles.map((file) => Boolean(file));
    const imageCount = imagePresence.filter(Boolean).length;
    let foundImageGap = false;
    for (const present of imagePresence) {
      if (!present) foundImageGap = true;
      if (present && foundImageGap) {
        Utils.toast('请从第 1 个图片槽位开始连续上传', 'error');
        return;
      }
    }
    if (imageCount < info.params_type.min_images) {
      Utils.toast(`至少需要 ${info.params_type.min_images} 张图片`, 'error');
      return;
    }

    const textValues = Array.from(
      this.elements.textInputs.querySelectorAll('[data-text-index]'),
      (input) => input.value.trim()
    );
    const lastTextIndex = textValues.findLastIndex((text) => text !== '');
    if (lastTextIndex >= 0 && textValues.slice(0, lastTextIndex).some((text) => text === '')) {
      Utils.toast('文字必须从第 1 个输入框开始连续填写', 'error');
      return;
    }
    const textCount = textValues.filter(Boolean).length;
    if (textCount < info.params_type.min_texts) {
      Utils.toast(`至少需要 ${info.params_type.min_texts} 段文字`, 'error');
      return;
    }
    if (info.key === 'always_like' && textCount < imageCount) {
      Utils.toast('每张图片都需要对应的一段文字', 'error');
      return;
    }

    let fd;
    try {
      fd = this.collectFormData();
    } catch (e) {
      Utils.toast(e.message, 'error');
      return;
    }
    if (!fd) return;

    const requestId = ++this.resultRequestId;
    const startedAt = performance.now();
    this.clearResult();
    this.elements.btnGenerate.disabled = true;
    this.elements.btnPreview.disabled = true;
    this.resultController = new AbortController();
    this.setGenerationStatus('正在生成，请稍候…');
    this.elements.btnGenerate.setAttribute('aria-busy', 'true');

    try {
      const blob = await API.generate(info.key, fd, this.resultController.signal);
      if (requestId !== this.resultRequestId || this.currentMeme !== info) return;
      const elapsedSec = ((performance.now() - startedAt) / 1000).toFixed(2);
      this.currentBlob = blob;
      if (this.currentResultUrl) URL.revokeObjectURL(this.currentResultUrl);
      this.currentResultUrl = URL.createObjectURL(blob);
      const img = this.elements.resultImage;
      img.onload = () => {
        if (requestId !== this.resultRequestId || this.currentMeme !== info) return;
        const dims = img.naturalWidth && img.naturalHeight
          ? ` · ${img.naturalWidth}×${img.naturalHeight}`
          : '';
        this.setGenerationStatus(`生成成功${dims} · ${Utils.formatBytes(blob.size)} · ${elapsedSec}s`);
      };
      img.src = this.currentResultUrl;
      this.elements.resultArea.style.display = 'block';
      this.elements.btnCopy.disabled = false;
      this.elements.btnDownload.disabled = false;
      Utils.toast('生成成功！', 'success', 2000);
      this.setGenerationStatus(`生成成功 · ${Utils.formatBytes(blob.size)} · ${elapsedSec}s`);
    } catch (e) {
      if (e.name === 'AbortError') return;
      if (requestId !== this.resultRequestId || this.currentMeme !== info) return;
      Utils.toast('生成失败: ' + e.message, 'error');
      this.setGenerationStatus('生成失败');
    } finally {
      if (requestId === this.resultRequestId) {
        this.elements.btnGenerate.disabled = false;
        this.elements.btnPreview.disabled = false;
        this.elements.btnGenerate.setAttribute('aria-busy', 'false');
      }
      this.resultController = null;
    }
  },

  async copyResult() {
    if (!this.currentBlob) return;
    if (this.currentBlob.type === 'image/gif') {
      Utils.toast('动图 GIF 暂不支持直接复制，请点击下载保存', 'info', 2800);
      return;
    }
    if (!navigator.clipboard || typeof ClipboardItem === 'undefined') {
      Utils.toast('当前浏览器不支持复制图片，请点击下载', 'error');
      return;
    }
    try {
      let pngBlob = this.currentBlob;
      if (pngBlob.type !== 'image/png') {
        const bitmap = await createImageBitmap(pngBlob);
        const canvas = document.createElement('canvas');
        canvas.width = bitmap.width;
        canvas.height = bitmap.height;
        const ctx = canvas.getContext('2d');
        ctx.drawImage(bitmap, 0, 0);
        bitmap.close();
        pngBlob = await new Promise((resolve) => canvas.toBlob(resolve, 'image/png'));
        canvas.width = 0;
        canvas.height = 0;
      }
      await navigator.clipboard.write([new ClipboardItem({ 'image/png': pngBlob })]);
      Utils.toast('已复制到剪贴板', 'success', 1800);
    } catch {
      Utils.toast('复制失败，请检查剪贴板权限或点击下载', 'error');
    }
  },

  download() {
    if (!this.currentBlob || !this.currentMeme || !this.currentResultUrl) return;
    const mimeExtensions = {
      'image/gif': 'gif',
      'image/jpeg': 'jpg',
      'image/png': 'png',
      'image/webp': 'webp',
    };
    const ext = mimeExtensions[this.currentBlob.type] || 'png';
    const a = document.createElement('a');
    a.href = this.currentResultUrl;
    a.download = `${this.currentMeme.key}.${ext}`;
    document.body.appendChild(a);
    a.click();
    a.remove();
  },

  close() {
    this.loadRequestId++;
    if (this.loadController) {
      this.loadController.abort();
      this.loadController = null;
    }
    this.resetEditor();
    Browser.state.selectedKey = null;
    Browser.elements.grid.querySelectorAll('.meme-card').forEach((c) => c.classList.remove('active'));
  },
};
