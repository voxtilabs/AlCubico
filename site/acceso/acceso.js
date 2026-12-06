const views = {
  login: document.getElementById('login'),
  registro: document.getElementById('registro'),
};

function showView(focus = false) {
  const mode = location.hash === '#registro' ? 'registro' : 'login';
  for (const [name, panel] of Object.entries(views)) panel.hidden = name !== mode;
  if (focus) {
    const heading = views[mode].querySelector('h1');
    heading.tabIndex = -1;
    heading.focus({ preventScroll: true });
  }
}

showView();
window.addEventListener('hashchange', () => showView(true));
document.addEventListener('submit', (event) => event.preventDefault());
