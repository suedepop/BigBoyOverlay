// Login screen shared by the control panel and the phone remote.

let overlayEl = null;
let waiting = [];

export function showLogin(store, message = '') {
  return new Promise(resolve => {
    waiting.push(resolve);
    if (overlayEl) {
      if (message) overlayEl.querySelector('.login-error').textContent = message;
      return;
    }
    overlayEl = document.createElement('div');
    overlayEl.className = 'login-screen';
    overlayEl.innerHTML = `
      <form class="login-box" autocomplete="on">
        <img src="assets/logo.svg" alt="" class="login-logo">
        <h2>Log in</h2>
        <label class="field"><span>Username</span>
          <input name="username" type="text" autocomplete="username" autocapitalize="none" spellcheck="false" required></label>
        <label class="field"><span>Password</span>
          <input name="password" type="password" autocomplete="current-password" required></label>
        <p class="login-error" role="alert"></p>
        <button class="btn primary" type="submit">Log in</button>
      </form>`;
    document.body.appendChild(overlayEl);
    const form = overlayEl.querySelector('form');
    const errorEl = overlayEl.querySelector('.login-error');
    errorEl.textContent = message;
    form.username.focus();

    form.addEventListener('submit', async e => {
      e.preventDefault();
      const button = form.querySelector('button');
      button.disabled = true;
      button.textContent = 'Checking…';
      errorEl.textContent = '';
      try {
        await store.login(form.username.value.trim(), form.password.value);
        overlayEl.remove();
        overlayEl = null;
        const done = waiting;
        waiting = [];
        done.forEach(r => r());
      } catch (err) {
        errorEl.textContent = err.message;
        form.password.select();
      } finally {
        button.disabled = false;
        button.textContent = 'Log in';
      }
    });
  });
}

// Shows the login screen until the user is logged in (server mode only).
export async function ensureLoggedIn(store) {
  if (store.mode !== 'server') return;
  store.onAuthRequired = () => showLogin(store, 'Your login expired. Please log in again.');
  if (!store.loggedIn) await showLogin(store);
}
