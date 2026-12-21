// Подтверждение внутри игры (вместо системного окна браузера). ask(текст) → Promise<boolean>.
export function ask(text, { ok = 'Да', cancel = 'Отмена', danger = false } = {}) {
  return new Promise(resolve => {
    const wrap = document.createElement('div');
    wrap.className = 'modal confirm';
    wrap.setAttribute('role', 'alertdialog');
    const panel = document.createElement('div');
    panel.className = 'panel';
    const p = document.createElement('p');
    p.textContent = text;
    const row = document.createElement('div');
    row.className = 'row';
    const no = document.createElement('button');
    no.textContent = cancel;
    const yes = document.createElement('button');
    yes.className = danger ? 'primary danger-fill' : 'primary';
    yes.textContent = ok;
    row.append(no, yes);
    panel.append(p, row);
    wrap.appendChild(panel);
    const done = v => { document.removeEventListener('keydown', onKey, true); wrap.remove(); resolve(v); };
    const onKey = e => {
      if (e.key === 'Escape') { e.stopPropagation(); done(false); }
      if (e.key === 'Enter') { e.preventDefault(); e.stopPropagation(); done(true); }
    };
    no.onclick = () => done(false);
    yes.onclick = () => done(true);
    wrap.onclick = e => { if (e.target === wrap) done(false); };
    document.addEventListener('keydown', onKey, true);
    document.body.appendChild(wrap);
    yes.focus();
  });
}
