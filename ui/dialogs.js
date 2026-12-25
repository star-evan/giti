const ESC = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
export const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ESC[c]);

const ctxMenu = document.getElementById('ctxMenu');
const modalBackdrop = document.getElementById('modalBackdrop');

export function hideContextMenu() {
  ctxMenu.classList.add('hidden');
  ctxMenu.innerHTML = '';
}

export function showContextMenu(x, y, items, onSelect) {
  if (!items.length) return;
  let html = '';
  items.forEach((item, idx) => {
    if (item.sep) {
      html += '<div class="ctx-sep"></div>';
    } else {
      html += `<div class="ctx-item" data-idx="${idx}">${item.icon ? `<i class="codicon codicon-${item.icon}"></i>` : ''}<span>${esc(item.label)}</span></div>`;
    }
  });
  ctxMenu.innerHTML = html;
  ctxMenu.classList.remove('hidden');

  const rect = ctxMenu.getBoundingClientRect();
  const left = Math.min(x, window.innerWidth - rect.width - 6);
  const top = Math.min(y, window.innerHeight - rect.height - 6);
  ctxMenu.style.left = `${Math.max(4, left)}px`;
  ctxMenu.style.top = `${Math.max(4, top)}px`;

  ctxMenu.onclick = (e) => {
    const el = e.target.closest('.ctx-item');
    if (!el) return;
    const item = items[Number(el.dataset.idx)];
    hideContextMenu();
    if (item) onSelect(item);
  };
}

document.addEventListener('mousedown', (e) => {
  if (!ctxMenu.classList.contains('hidden') && !e.target.closest('#ctxMenu')) {
    hideContextMenu();
  }
});
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') hideContextMenu();
});

export function promptConfirm(title, detail, confirmLabel = 'Confirm') {
  return new Promise((resolve) => {
    modalBackdrop.innerHTML = `
      <div class="modal-box" role="dialog">
        <div class="modal-head"><span>${esc(title)}</span></div>
        ${detail ? `<div class="modal-body"><div class="modal-desc">${esc(detail)}</div></div>` : ''}
        <div class="modal-foot">
          <button class="btn secondary" data-act="cancel">Cancel</button>
          <button class="btn" data-act="ok">${esc(confirmLabel)}</button>
        </div>
      </div>`;
    modalBackdrop.classList.remove('hidden');
    const close = (val) => {
      modalBackdrop.classList.add('hidden');
      modalBackdrop.innerHTML = '';
      window.removeEventListener('keydown', onKey);
      resolve(val);
    };
    const onKey = (e) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        close(false);
      }
    };
    window.addEventListener('keydown', onKey);
    modalBackdrop.onclick = (e) => {
      if (e.target === modalBackdrop) return close(false);
      const act = e.target.closest('[data-act]')?.dataset.act;
      if (act === 'ok') close(true);
      else if (act === 'cancel') close(false);
    };
    modalBackdrop.querySelector('[data-act="ok"]')?.focus();
  });
}

export function promptInput(title, promptText, initialValue = '', placeholder = '') {
  return new Promise((resolve) => {
    modalBackdrop.innerHTML = `
      <div class="modal-box" role="dialog">
        <div class="modal-head"><span>${esc(title)}</span></div>
        <div class="modal-body">
          ${promptText ? `<div class="modal-desc">${esc(promptText)}</div>` : ''}
          <input class="modal-input" id="modalInput" type="text" value="${esc(initialValue)}" placeholder="${esc(placeholder)}" spellcheck="false" />
        </div>
        <div class="modal-foot">
          <button class="btn secondary" data-act="cancel">Cancel</button>
          <button class="btn" data-act="ok">OK</button>
        </div>
      </div>`;
    modalBackdrop.classList.remove('hidden');
    const input = document.getElementById('modalInput');
    input.focus();
    input.select();
    const close = (val) => {
      modalBackdrop.classList.add('hidden');
      modalBackdrop.innerHTML = '';
      window.removeEventListener('keydown', onKey);
      resolve(val);
    };
    const onKey = (e) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        close(undefined);
      } else if (e.key === 'Enter') {
        e.preventDefault();
        close(input.value);
      }
    };
    window.addEventListener('keydown', onKey);
    modalBackdrop.onclick = (e) => {
      if (e.target === modalBackdrop) return close(undefined);
      const act = e.target.closest('[data-act]')?.dataset.act;
      if (act === 'ok') close(input.value);
      else if (act === 'cancel') close(undefined);
    };
  });
}

export function promptQuickPick(title, options) {
  return new Promise((resolve) => {
    const itemsHtml = options
      .map(
        (opt, i) => `
      <button class="modal-pick" data-idx="${i}">
        <span class="p-title">${esc(opt.label)}</span>
        ${opt.description ? `<span class="p-desc">${esc(opt.description)}</span>` : ''}
      </button>`,
      )
      .join('');
    modalBackdrop.innerHTML = `
      <div class="modal-box" role="dialog">
        <div class="modal-head"><span>${esc(title)}</span></div>
        <div class="modal-body"><div class="modal-picks">${itemsHtml}</div></div>
        <div class="modal-foot">
          <button class="btn secondary" data-act="cancel">Cancel</button>
        </div>
      </div>`;
    modalBackdrop.classList.remove('hidden');
    const close = (val) => {
      modalBackdrop.classList.add('hidden');
      modalBackdrop.innerHTML = '';
      window.removeEventListener('keydown', onKey);
      resolve(val);
    };
    const onKey = (e) => {
      if (e.key === 'Escape') close(undefined);
    };
    window.addEventListener('keydown', onKey);
    modalBackdrop.onclick = (e) => {
      if (e.target === modalBackdrop) return close(undefined);
      const pick = e.target.closest('[data-idx]');
      if (pick) return close(options[Number(pick.dataset.idx)]);
      if (e.target.closest('[data-act="cancel"]')) close(undefined);
    };
    modalBackdrop.querySelector('.modal-pick')?.focus();
  });
}
