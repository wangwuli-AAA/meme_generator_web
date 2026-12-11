document.addEventListener('DOMContentLoaded', () => {
  Form.init();
  Browser.init();
  document.getElementById('btn-logout').addEventListener('click', async () => {
    const button = document.getElementById('btn-logout');
    button.disabled = true;
    try {
      await API.logout();
    } finally {
      window.location.reload();
    }
  });

  document.addEventListener('keydown', (event) => {
    const target = event.target;
    const isEditable = target && (
      target.tagName === 'INPUT'
      || target.tagName === 'TEXTAREA'
      || target.tagName === 'SELECT'
      || target.isContentEditable
    );

    if ((event.ctrlKey || event.metaKey) && event.key === 'Enter') {
      if (Form.currentMeme && !Form.elements.btnGenerate.disabled) {
        event.preventDefault();
        Form.generate();
      }
      return;
    }

    if (event.key === '/' && !isEditable && !event.ctrlKey && !event.metaKey && !event.altKey) {
      event.preventDefault();
      Browser.elements.searchInput.focus();
      Browser.elements.searchInput.select();
      return;
    }

    if (event.key === 'Escape') {
      if (target === Browser.elements.searchInput && Browser.elements.searchInput.value) {
        Browser.elements.clearSearch.click();
      } else if (Form.currentMeme) {
        Form.close();
      }
    }
  });
});
