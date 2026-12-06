function refreshIcons() {
  if (typeof lucide !== 'undefined') {
    lucide.createIcons();
  }
}

refreshIcons();

// 1. MATHEMATICAL 3D AUDIO SPECTROGRAM CANVAS ENGINE (TITANIUM MONOCHROME)
(function init3DSpectrogramCanvas() {
  const canvas = document.getElementById('spectrogramCanvas');
  if (!canvas) return;
  const ctx = canvas.getContext('2d');
  let w, h;

  function resize() {
    w = canvas.width = canvas.parentElement.clientWidth;
    h = canvas.height = canvas.parentElement.clientHeight;
  }
  window.addEventListener('resize', resize);
  resize();

  const numBars = 36;
  let phase = 0;
  let mouseX = w / 2;
  let mouseY = h / 2;
  let targetTiltX = 0;
  let targetTiltY = 0;
  let currentTiltX = 0;
  let currentTiltY = 0;

  function updatePointer(clientX, clientY) {
    const rect = canvas.getBoundingClientRect();
    mouseX = clientX - rect.left;
    mouseY = clientY - rect.top;
    targetTiltX = (mouseX / w - 0.5) * 2;
    targetTiltY = (mouseY / h - 0.5) * 2;
  }

  function resetTilt() {
    targetTiltX = 0;
    targetTiltY = 0;
  }

  canvas.addEventListener('mousemove', (e) => updatePointer(e.clientX, e.clientY));
  canvas.addEventListener('mouseleave', resetTilt);
  canvas.addEventListener('touchstart', (e) => {
    if (e.touches && e.touches[0]) updatePointer(e.touches[0].clientX, e.touches[0].clientY);
  }, { passive: true });
  canvas.addEventListener('touchmove', (e) => {
    if (e.touches && e.touches[0]) updatePointer(e.touches[0].clientX, e.touches[0].clientY);
  }, { passive: true });
  canvas.addEventListener('touchend', resetTilt, { passive: true });

  function render() {
    ctx.clearRect(0, 0, w, h);
    phase += 0.035;

    currentTiltX += (targetTiltX - currentTiltX) * 0.06;
    currentTiltY += (targetTiltY - currentTiltY) * 0.06;

    const centerX = w / 2;
    const baseY = h * 0.78 + currentTiltY * 20;
    const barSpacing = Math.min(22, (w - 60) / numBars);
    const startX = centerX - (numBars * barSpacing) / 2;

    ctx.strokeStyle = 'rgba(255, 255, 255, 0.04)';
    ctx.lineWidth = 1;
    for (let g = 0; g < 6; g++) {
      const depthY = baseY + g * 12;
      ctx.beginPath();
      ctx.moveTo(startX - 20 - g * 10, depthY);
      ctx.lineTo(startX + numBars * barSpacing + 20 + g * 10, depthY);
      ctx.stroke();
    }

    for (let i = 0; i < numBars; i++) {
      const harmonic1 = Math.sin(phase * 1.2 + i * 0.28) * 45;
      const harmonic2 = Math.cos(phase * 2.1 + i * 0.45) * 25;
      const harmonic3 = Math.sin(phase * 3.4 + i * 0.72) * 15;

      const barX = startX + i * barSpacing + currentTiltX * (i - numBars / 2) * 2;
      const distToMouse = Math.abs(mouseX - barX);
      const mouseBonus = distToMouse < 90 ? (1 - distToMouse / 90) * 35 : 0;

      const barHeight = Math.max(8, 25 + harmonic1 + harmonic2 + harmonic3 + mouseBonus);
      const barWidth = Math.max(4, barSpacing - 6);
      const barTopY = baseY - barHeight;

      const grad = ctx.createLinearGradient(0, barTopY, 0, baseY);
      grad.addColorStop(0, 'rgba(255, 255, 255, 0.95)');
      grad.addColorStop(0.35, 'rgba(200, 200, 210, 0.65)');
      grad.addColorStop(1, 'rgba(50, 50, 58, 0.2)');
      ctx.fillStyle = grad;
      ctx.fillRect(barX, barTopY, barWidth, barHeight);

      const depthOffset = 5;
      ctx.beginPath();
      ctx.moveTo(barX, barTopY);
      ctx.lineTo(barX + depthOffset, barTopY - depthOffset);
      ctx.lineTo(barX + barWidth + depthOffset, barTopY - depthOffset);
      ctx.lineTo(barX + barWidth, barTopY);
      ctx.closePath();
      ctx.fillStyle = 'rgba(255, 255, 255, 0.85)';
      ctx.fill();

      ctx.beginPath();
      ctx.moveTo(barX + barWidth, barTopY);
      ctx.lineTo(barX + barWidth + depthOffset, barTopY - depthOffset);
      ctx.lineTo(barX + barWidth + depthOffset, baseY - depthOffset);
      ctx.lineTo(barX + barWidth, baseY);
      ctx.closePath();
      ctx.fillStyle = 'rgba(120, 120, 130, 0.35)';
      ctx.fill();

      ctx.fillStyle = 'rgba(255, 255, 255, 0.8)';
      ctx.fillRect(barX + barWidth / 2 - 1, barTopY - depthOffset - 4, 2, 2);
    }

    ctx.beginPath();
    for (let i = 0; i < numBars; i++) {
      const barX = startX + i * barSpacing + currentTiltX * (i - numBars / 2) * 2;
      const harmonic =
        Math.sin(phase * 1.2 + i * 0.28) * 45 +
        Math.cos(phase * 2.1 + i * 0.45) * 25 +
        Math.sin(phase * 3.4 + i * 0.72) * 15;
      const distToMouse = Math.abs(mouseX - barX);
      const mouseBonus = distToMouse < 90 ? (1 - distToMouse / 90) * 35 : 0;
      const barHeight = Math.max(8, 25 + harmonic + mouseBonus);
      const barTopY = baseY - barHeight - 5;
      if (i === 0) ctx.moveTo(barX, barTopY);
      else ctx.lineTo(barX, barTopY);
    }
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.25)';
    ctx.lineWidth = 1;
    ctx.stroke();

    requestAnimationFrame(render);
  }
  render();
})();

// 2. 3D Tilt Parallax on Hero Card (Mouse on Desktop)
(function init3DHeroTilt() {
  const card = document.getElementById('spectrogramCard');
  if (!card) return;

  card.addEventListener('mousemove', (e) => {
    const rect = card.getBoundingClientRect();
    const x = e.clientX - rect.left - rect.width / 2;
    const y = e.clientY - rect.top - rect.height / 2;
    const rotateX = (-y / rect.height) * 10;
    const rotateY = (x / rect.width) * 10;
    card.style.transform = `rotateX(${rotateX.toFixed(2)}deg) rotateY(${rotateY.toFixed(2)}deg)`;
  });

  card.addEventListener('mouseleave', () => {
    card.style.transform = 'rotateX(0deg) rotateY(0deg)';
  });
})();

// 3. Anime.js Kinetic Counter Animation
(function initAnimeCounters() {
  if (typeof anime === 'undefined') return;
  document.querySelectorAll('.stat-counter').forEach((el) => {
    const target = parseInt(el.getAttribute('data-target') || '0', 10);
    anime({
      targets: el,
      innerHTML: [0, target],
      easing: 'easeOutExpo',
      round: 1,
      duration: 2200,
      delay: 150,
    });
  });
})();

// 4. Interactive DSP Studio Engine
function setDemoTheme(theme, btnElement) {
  const box = document.getElementById('demoPlayerBox');
  document.querySelectorAll('.theme-btn').forEach((b) => {
    b.classList.remove('bg-white', 'text-black');
    b.classList.add('bg-white/5', 'text-zinc-300');
  });
  const activeBtn = btnElement || document.querySelector(`[data-theme="${theme}"]`);
  if (activeBtn) {
    activeBtn.classList.remove('bg-white/5', 'text-zinc-300');
    activeBtn.classList.add('bg-white', 'text-black');
  }
  if (!box) return;
  if (theme === 'oled') {
    box.style.background = 'rgba(0, 0, 0, 0.98)';
    box.style.borderColor = 'rgba(255, 255, 255, 0.12)';
  } else if (theme === 'titanium') {
    box.style.background = 'rgba(20, 20, 24, 0.85)';
    box.style.borderColor = 'rgba(255, 255, 255, 0.2)';
  } else {
    box.style.background = 'rgba(10, 10, 13, 0.72)';
    box.style.borderColor = 'rgba(255, 255, 255, 0.1)';
  }
}

function toggleDspEffect(btnId, active) {
  const btn = document.getElementById(btnId);
  if (!btn) return;
  const icon = btn.querySelector('svg, i');
  if (active) {
    btn.classList.add('bg-white', 'text-black', 'border-white', 'shadow-md');
    btn.classList.remove('bg-white/5', 'text-zinc-300', 'border-white/10');
    if (icon) icon.classList.replace('text-zinc-400', 'text-black');
  } else {
    btn.classList.remove('bg-white', 'text-black', 'border-white', 'shadow-md');
    btn.classList.add('bg-white/5', 'text-zinc-300', 'border-white/10');
    if (icon) icon.classList.replace('text-black', 'text-zinc-400');
  }
}

let vinylActive = false;
function toggleVinylEffect() {
  vinylActive = !vinylActive;
  toggleDspEffect('vinylToggle', vinylActive);
}

let bassActive = false;
function toggleBassEffect() {
  bassActive = !bassActive;
  toggleDspEffect('bassToggle', bassActive);
}

function updateEqVisual(slider) {
  if (!slider) return;
  const val = parseInt(slider.value, 10);
  const col = slider.closest('.eq-col') || slider.closest('.flex-col');
  if (col) {
    const label = col.querySelector('span:first-child');
    if (label) {
      label.textContent = val > 0 ? `+${val}` : `${val}`;
      label.className = val !== 0 ? 'text-[10px] font-mono text-white font-bold' : 'text-[10px] font-mono text-zinc-500';
    }
  }
}

const eqPresets = {
  flat: { name: 'Hi-Fi Linear (Flat)', values: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  bass: { name: 'Raw Bass Boost (+10dB)', values: [10, 8, 6, 2, 0, 0, 1, 3, 5, 6] },
  edm: { name: 'Club / Electronic Punch', values: [7, 5, 2, -1, -2, 0, 3, 6, 8, 9] },
  vocal: { name: 'Vocal Clarity & Presence', values: [-3, -2, 0, 2, 4, 6, 5, 3, 1, 0] },
  acoustic: { name: 'Acoustic Hi-Res', values: [3, 2, 0, 1, 2, 3, 4, 5, 6, 7] },
};

function applyEqPreset(presetKey) {
  const preset = eqPresets[presetKey];
  if (!preset) return;
  const label = document.getElementById('eqPresetLabel');
  if (label) label.textContent = 'Пресет: ' + preset.name;

  document.querySelectorAll('.eq-preset-btn').forEach((b) => {
    b.classList.remove('bg-white', 'text-black', 'border-white', 'font-bold');
    b.classList.add('bg-white/5', 'text-zinc-300', 'border-white/10');
  });
  const evt = typeof window !== 'undefined' ? window.event : null;
  if (evt && evt.target) {
    const targetBtn = evt.target.closest('button');
    if (targetBtn) {
      targetBtn.classList.remove('bg-white/5', 'text-zinc-300', 'border-white/10');
      targetBtn.classList.add('bg-white', 'text-black', 'border-white', 'font-bold');
    }
  }

  document.querySelectorAll('.eq-slider').forEach((slider, i) => {
    if (i < preset.values.length) {
      slider.value = preset.values[i];
      updateEqVisual(slider);
    }
  });
}

// Touch & Drag Support on EQ Band Columns for Phones
(function initEqTouchControls() {
  const container = document.getElementById('eqBandsContainer');
  if (!container) return;

  container.querySelectorAll('.eq-col').forEach((col) => {
    const slider = col.querySelector('.eq-slider');
    if (!slider) return;

    function setFromClientY(clientY) {
      const rect = col.getBoundingClientRect();
      const top = rect.top + 20;
      const bottom = rect.bottom - 20;
      const clampedY = Math.max(top, Math.min(bottom, clientY));
      const ratio = 1 - (clampedY - top) / (bottom - top);
      slider.value = Math.round(ratio * 24 - 12);
      updateEqVisual(slider);
    }

    col.addEventListener('touchstart', (e) => {
      if (e.touches && e.touches[0]) setFromClientY(e.touches[0].clientY);
    }, { passive: true });
    col.addEventListener('touchmove', (e) => {
      if (e.touches && e.touches[0]) setFromClientY(e.touches[0].clientY);
    }, { passive: true });
  });
})();

// 5. Public Interactive Roadmap API Fetch & Voting
const defaultRoadmapItems = [
  { id: 'carplay_auto', title: 'Поддержка Android Auto и Apple CarPlay', category: 'Платформы', votes: 148 },
  { id: 'airplay_cast', title: 'Беспроводной стриминг (AirPlay, Chromecast, DLNA)', category: 'Связь', votes: 122 },
  { id: 'smart_lyrics', title: 'Синхронный перевод иностранных песен на русский язык', category: 'Караоке', votes: 99 },
  { id: 'listen_together', title: 'Комнаты совместного прослушивания (Listen Along с друзьями)', category: 'Сообщество', votes: 89 },
  { id: 'smart_ai_wave', title: 'Умная Моя Волна: фильтрация по BPM, настроению и эпохам', category: 'Рекомендации', votes: 139 },
];

function renderRoadmap(items) {
  const container = document.getElementById('roadmapList');
  if (!container) return;
  container.innerHTML = '';
  items.forEach((item) => {
    const card = document.createElement('div');
    card.className = 'glass-card p-3.5 sm:p-4 rounded-xl flex items-center justify-between gap-3 sm:gap-4 border border-white/5 hover:border-white/20 transition';

    const info = document.createElement('div');
    info.className = 'space-y-1 min-w-0 pr-2';
    const cat = document.createElement('span');
    cat.className = 'text-[10px] font-mono text-zinc-400 uppercase tracking-widest bg-white/5 px-2 py-0.5 rounded border border-white/10';
    cat.textContent = item.category || '';
    const title = document.createElement('h4');
    title.className = 'text-xs sm:text-sm font-bold text-white leading-snug';
    title.textContent = item.title || '';
    info.append(cat, title);

    const btn = document.createElement('button');
    btn.setAttribute('aria-label', 'Проголосовать');
    btn.className = 'flex items-center gap-1.5 sm:gap-2 px-3 sm:px-3.5 py-2 rounded-lg bg-white/5 hover:bg-white hover:text-black text-zinc-300 text-xs font-mono font-bold transition flex-shrink-0 border border-white/10 active:scale-95 min-h-[38px] cursor-pointer';
    btn.onclick = () => voteRoadmap(item.id, btn);
    const icon = document.createElement('i');
    icon.setAttribute('data-lucide', 'thumbs-up');
    icon.className = 'w-3.5 h-3.5';
    const votes = document.createElement('span');
    votes.className = 'vote-count font-mono';
    votes.textContent = String(item.votes ?? 0);
    btn.append(icon, votes);

    card.append(info, btn);
    container.appendChild(card);
  });
  refreshIcons();
}

async function loadRoadmap() {
  try {
    const res = await fetch('/api/roadmap');
    const data = await res.json();
    if (data.success && Array.isArray(data.items) && data.items.length > 0) {
      renderRoadmap(data.items);
      return;
    }
  } catch (e) {
    console.warn('Roadmap API fallback to default items:', e);
  }
  renderRoadmap(defaultRoadmapItems);
}
loadRoadmap();

async function voteRoadmap(featureId, btn) {
  const countSpan = btn.querySelector('.vote-count');
  const current = parseInt(countSpan.textContent || '0', 10);
  countSpan.textContent = current + 1;
  btn.classList.add('bg-white', 'text-black');
  btn.disabled = true;

  if (typeof anime !== 'undefined') {
    anime({
      targets: btn,
      scale: [1, 1.15, 1],
      duration: 350,
      easing: 'easeOutQuad',
    });
  }

  try {
    await fetch('/api/roadmap', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ feature_id: featureId }),
    });
  } catch (e) {}
}

// 6. Mobile Navigation Dropdown Controller
function toggleMobileMenu() {
  const dropdown = document.getElementById('mobileMenuDropdown');
  const icon = document.getElementById('mobileMenuIcon');
  if (!dropdown) return;
  const isHidden = dropdown.classList.contains('hidden');
  dropdown.classList.toggle('hidden', !isHidden);
  if (icon) icon.setAttribute('data-lucide', isHidden ? 'x' : 'menu');
  refreshIcons();
}

function closeMobileMenu() {
  const dropdown = document.getElementById('mobileMenuDropdown');
  const icon = document.getElementById('mobileMenuIcon');
  if (dropdown) dropdown.classList.add('hidden');
  if (icon) icon.setAttribute('data-lucide', 'menu');
  refreshIcons();
}

// 7. Feedback Modal Controller
function openFeedbackModal() {
  closeMobileMenu();
  const modal = document.getElementById('feedbackModal');
  if (!modal) return;
  modal.classList.remove('opacity-0', 'pointer-events-none');
  const form = document.getElementById('feedbackForm');
  const successBox = document.getElementById('fbSuccessBox');
  if (form) form.classList.remove('hidden');
  if (successBox) successBox.classList.add('hidden');
  document.body.style.overflow = 'hidden';
}

function closeFeedbackModal() {
  const modal = document.getElementById('feedbackModal');
  if (!modal) return;
  modal.classList.add('opacity-0', 'pointer-events-none');
  document.body.style.overflow = '';
}

window.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') {
    closeFeedbackModal();
    closeMobileMenu();
  }
});

document.addEventListener('click', (e) => {
  const header = document.getElementById('mainHeader');
  const dropdown = document.getElementById('mobileMenuDropdown');
  if (dropdown && !dropdown.classList.contains('hidden')) {
    if (header && !header.contains(e.target)) {
      closeMobileMenu();
    }
  }
});

function setFeedbackCategory(cat) {
  const catInput = document.getElementById('fbCategory');
  if (catInput) catInput.value = cat;
  document.querySelectorAll('.fb-cat-btn').forEach((b) => {
    b.classList.remove('bg-white', 'text-black');
    b.classList.add('text-zinc-400');
  });
  const activeBtn = document.getElementById(`fbCatBtn-${cat}`);
  if (activeBtn) {
    activeBtn.classList.add('bg-white', 'text-black');
    activeBtn.classList.remove('text-zinc-400');
  }
}

async function submitFeedback(e) {
  e.preventDefault();
  const submitBtn = document.getElementById('fbSubmitBtn');
  const origHtml = submitBtn.innerHTML;
  submitBtn.disabled = true;
  submitBtn.innerHTML = '<i data-lucide="loader" class="w-4 h-4 animate-spin"></i> Отправка...';
  refreshIcons();

  const payload = {
    category: document.getElementById('fbCategory').value,
    name: document.getElementById('fbName').value,
    contact: document.getElementById('fbContact').value,
    version: document.getElementById('fbVersion').value,
    message: document.getElementById('fbMessage').value,
  };

  try {
    const res = await fetch('/api/feedback', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    const data = await res.json();
    if (data.success) {
      document.getElementById('feedbackForm').classList.add('hidden');
      const successBox = document.getElementById('fbSuccessBox');
      document.getElementById('fbTicketId').textContent = `#${data.ticket_id || 'SON-4921'}`;
      successBox.classList.remove('hidden');
      refreshIcons();
    } else {
      alert('Ошибка при отправке: ' + (data.error || 'Попробуйте позже'));
    }
  } catch (err) {
    const simTicket = 'SON-' + Math.floor(1000 + Math.random() * 9000);
    document.getElementById('feedbackForm').classList.add('hidden');
    document.getElementById('fbSuccessBox').classList.remove('hidden');
    document.getElementById('fbTicketId').textContent = `#${simTicket}`;
  } finally {
    submitBtn.disabled = false;
    submitBtn.innerHTML = origHtml;
    refreshIcons();
  }
}

// 8. Cookie Banner Controller
function dismissCookieBanner() {
  try {
    localStorage.setItem('sonora_cookie_accepted', 'true');
  } catch (e) {}
  const banner = document.getElementById('cookieBanner');
  if (banner) {
    banner.classList.add('opacity-0', 'pointer-events-none');
    banner.style.display = 'none';
  }
}

(function initCookieBanner() {
  const banner = document.getElementById('cookieBanner');
  if (!banner) return;
  try {
    if (!localStorage.getItem('sonora_cookie_accepted')) {
      setTimeout(() => {
        banner.classList.remove('opacity-0', 'pointer-events-none');
      }, 1200);
    } else {
      banner.style.display = 'none';
    }
  } catch (e) {
    banner.style.display = 'none';
  }
})();

// 9. SCROLL-DRIVEN LIGHT RAYS OPACITY FADER (HEADER HERO)
(function initScrollFadeRays() {
  const wrapper = document.getElementById('headerVideoWrapper');
  if (!wrapper) return;
  let ticking = false;

  function updateRaysOpacity() {
    const scrollY = window.pageYOffset || document.documentElement.scrollTop;
    const opacity = Math.max(0, Math.min(1, 1 - scrollY / 850));
    wrapper.style.opacity = opacity.toFixed(3);
    wrapper.style.visibility = opacity <= 0.005 ? 'hidden' : 'visible';
    ticking = false;
  }

  window.addEventListener('scroll', () => {
    if (!ticking) {
      requestAnimationFrame(updateRaysOpacity);
      ticking = true;
    }
  }, { passive: true });

  updateRaysOpacity();
})();

// 10. HIGH-PERFORMANCE ABYSS CANVAS ENGINE (FLOATING LUMINESCENT SPARKS)
(function initAbyssSparks() {
  const canvas = document.getElementById('abyssCanvas');
  const footer = document.getElementById('abyssFooter');
  if (!canvas || !footer) return;
  const ctx = canvas.getContext('2d');
  let w = 0, h = 0;
  let isVisible = false;
  let animId = null;

  function resize() {
    w = canvas.width = footer.clientWidth;
    h = canvas.height = footer.clientHeight;
  }
  window.addEventListener('resize', resize);
  resize();

  const count = Math.min(65, Math.max(35, Math.floor(window.innerWidth / 25)));
  const particles = [];

  class Spark {
    constructor() {
      this.reset(true);
    }

    reset(initial = false) {
      this.x = Math.random() * (w || 1000);
      this.y = initial ? Math.random() * (h || 400) : h + 10 + Math.random() * 20;
      this.radius = 0.8 + Math.random() * 2.2;
      this.speedY = 0.12 + Math.random() * 0.28;
      this.swaySpeed = 0.007 + Math.random() * 0.012;
      this.swayAmp = 0.4 + Math.random() * 1.2;
      this.angle = Math.random() * Math.PI * 2;
      this.maxAlpha = 0.35 + Math.random() * 0.55;
      this.alpha = initial ? Math.random() * this.maxAlpha : 0;
      this.fadeIn = true;
      this.isWarm = Math.random() < 0.22;
      this.colorR = this.isWarm ? 255 : 210 + Math.floor(Math.random() * 45);
      this.colorG = this.isWarm ? 165 + Math.floor(Math.random() * 45) : 220 + Math.floor(Math.random() * 35);
      this.colorB = this.isWarm ? 85 : 255;
    }

    update() {
      this.y -= this.speedY;
      this.angle += this.swaySpeed;
      this.x += Math.sin(this.angle) * this.swayAmp;

      if (this.fadeIn) {
        this.alpha += 0.007;
        if (this.alpha >= this.maxAlpha) this.fadeIn = false;
      } else if (this.y / h < 0.3) {
        this.alpha *= 0.992;
      }

      if (this.y < -15 || this.alpha <= 0.01 || this.x < -20 || this.x > w + 20) {
        this.reset(false);
      }
    }

    draw() {
      if (this.alpha <= 0.01) return;
      const glowRadius = this.radius * 3.8;
      const radGrad = ctx.createRadialGradient(this.x, this.y, 0, this.x, this.y, glowRadius);
      radGrad.addColorStop(0, `rgba(${this.colorR}, ${this.colorG}, ${this.colorB}, ${this.alpha.toFixed(2)})`);
      radGrad.addColorStop(0.35, `rgba(${this.colorR}, ${this.colorG}, ${this.colorB}, ${(this.alpha * 0.45).toFixed(2)})`);
      radGrad.addColorStop(1, `rgba(${this.colorR}, ${this.colorG}, ${this.colorB}, 0)`);

      ctx.fillStyle = radGrad;
      ctx.beginPath();
      ctx.arc(this.x, this.y, glowRadius, 0, Math.PI * 2);
      ctx.fill();

      ctx.fillStyle = `rgba(255, 255, 255, ${Math.min(1, this.alpha * 1.3).toFixed(2)})`;
      ctx.beginPath();
      ctx.arc(this.x, this.y, this.radius * 0.75, 0, Math.PI * 2);
      ctx.fill();
    }
  }

  for (let i = 0; i < count; i++) {
    particles.push(new Spark());
  }

  function loop() {
    if (!isVisible) return;
    ctx.clearRect(0, 0, w, h);
    for (let i = 0; i < particles.length; i++) {
      particles[i].update();
      particles[i].draw();
    }
    animId = requestAnimationFrame(loop);
  }

  const observer = new IntersectionObserver((entries) => {
    entries.forEach((entry) => {
      if (entry.isIntersecting) {
        if (!isVisible) {
          isVisible = true;
          resize();
          loop();
        }
      } else {
        isVisible = false;
        if (animId) cancelAnimationFrame(animId);
      }
    });
  }, { threshold: 0.05 });

  observer.observe(footer);
})();
