// Общие функции отрисовки карт (игра и админка).
(function () {
  const SUIT = { S: '♠', H: '♥', D: '♦', C: '♣' };
  const RANK = { 1: 'A', 11: 'J', 12: 'Q', 13: 'K' };
  const rankName = r => RANK[r] || String(r);

  // Изображение джокера: JOKER.png, если загружен; иначе встроенный joker.svg.
  function jokerSrc(img) {
    img.src = '/img/JOKER.png';
    img.onerror = () => { img.onerror = null; img.src = '/img/joker.svg'; };
  }
  function initJokers(root = document) {
    root.querySelectorAll('img[data-joker]').forEach(jokerSrc);
  }

  function cardEl(card, opts = {}) {
    const el = document.createElement('div');
    el.className = 'card';
    el.dataset.id = card.id;
    if (card.joker) {
      el.classList.add('joker');
      const img = document.createElement('img');
      img.alt = 'Джокер';
      img.draggable = false;
      jokerSrc(img);
      el.appendChild(img);
      if (opts.as) {
        const t = document.createElement('span');
        t.className = 'as';
        t.textContent = '=' + rankName(opts.as);
        el.appendChild(t);
      }
    } else {
      if (card.suit === 'H' || card.suit === 'D') el.classList.add('red');
      el.innerHTML = `<span class="tl">${rankName(card.rank)}<br>${SUIT[card.suit]}</span><span class="mid">${SUIT[card.suit]}</span>`;
    }
    return el;
  }

  function label(card) { return card.joker ? 'Джокер' : rankName(card.rank) + SUIT[card.suit]; }

  window.Cards = { cardEl, label, rankName, SUIT, initJokers };
})();
