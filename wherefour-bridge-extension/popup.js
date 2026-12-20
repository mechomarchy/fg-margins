chrome.runtime.sendMessage({ type: 'POPUP_CHECK_SESSION' }, (res) => {
  const dot = document.getElementById('dot');
  const txt = document.getElementById('statusText');
  if (chrome.runtime.lastError || !res) {
    dot.className = 'dot warn';
    txt.textContent = 'Bridge initializing…';
    return;
  }
  if (res.loggedIn) {
    dot.className = 'dot ok';
    txt.textContent = 'Signed in to Wherefour';
  } else {
    dot.className = 'dot warn';
    txt.textContent = 'Sign in to Wherefour first';
  }
});
