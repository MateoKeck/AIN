const form = document.getElementById('loginForm');
const error = document.getElementById('loginError');

form.addEventListener('submit', async (e) => {
  e.preventDefault();
  error.hidden = true;
  const button = form.querySelector('button');
  button.disabled = true;
  try {
    const res = await fetch('/api/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code: document.getElementById('code').value }) });
    if (res.ok) { location.href = '/'; return; }
    const body = await res.json().catch(() => ({}));
    error.textContent = body.error || 'Could not sign in.';
  } catch {
    error.textContent = 'Could not reach the server. Check your connection.';
  }
  error.hidden = false;
  button.disabled = false;
});
