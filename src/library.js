// 녹화 보관함: 목록, 재생, 잠금, 공유, 삭제
import { Share } from '@capacitor/share';
import { Capacitor } from '@capacitor/core';
import { onClips, setLocked, deleteClip, usage, playableSrc } from './store.js';
import { settings } from './settings.js';
import { toast, esc } from './ui.js';
import { prepareShareFile } from './media.js';

const $ = (id) => document.getElementById(id);
const pad = (n) => String(n).padStart(2, '0');
let filter = 'all';
let clips = [];
const LOCK = '<svg class="ic" viewBox="0 0 24 24"><rect x="5" y="11" width="14" height="10" rx="2"/><path d="M8 11V7a4 4 0 0 1 8 0v4"/></svg>';
const UNLOCK = '<svg class="ic" viewBox="0 0 24 24"><rect x="5" y="11" width="14" height="10" rx="2"/><path d="M8 11V7a4 4 0 0 1 7.7-1.5"/></svg>';
const PLAY = '<svg class="ic" viewBox="0 0 24 24" style="color:#fff"><path d="M8 5v14l11-7z"/></svg>';
const mb = (b) => (b / 1048576).toFixed(b > 100 * 1048576 ? 0 : 1) + 'MB';
const startOfDay = (t) => { const d = new Date(t); d.setHours(0, 0, 0, 0); return d.getTime(); };

function render() {
  const u = usage();
  const limit = settings.get('limitMB') * 1048576;
  $('lib-used').textContent = `${mb(u.all)} 사용 중`;
  $('lib-limit').textContent = `한도 ${settings.get('limitMB') >= 1024 ? settings.get('limitMB') / 1024 + 'GB' : settings.get('limitMB') + 'MB'}`;
  $('use-locked').style.width = Math.min(100, (u.locked / limit) * 100) + '%';
  $('use-normal').style.width = Math.min(100, (u.normal / limit) * 100) + '%';
  $('lg-locked').textContent = `잠금 ${mb(u.locked)}`;
  $('lg-normal').textContent = `일반 ${mb(u.normal)}`;

  const today = startOfDay(Date.now());
  const shown = clips.filter((c) => filter === 'all' || (filter === 'locked' ? c.locked : c.start >= today));
  const list = $('clip-list');
  if (!shown.length) { list.innerHTML = '<div class="empty">아직 녹화된 영상이 없어요</div>'; return; }
  list.innerHTML = shown.map((c) => {
    const d = new Date(c.start);
    const days = Math.floor((today - startOfDay(c.start)) / 86400000);
    const dl = days <= 0 ? '<span class="dtag">오늘 녹화</span>' : `<span class="dtag late">${days}일 지남</span>`;
    return `<div class="clip ${c.locked ? 'locked' : ''}" data-id="${esc(c.id)}">
      <button class="thumb" data-act="play" aria-label="재생">${PLAY}<span class="dur">${pad(Math.floor((c.dur || 0) / 60))}:${pad((c.dur || 0) % 60)}</span></button>
      <div class="clip-info">
        <div class="clip-time"><span class="muted" style="font-size:12px">${d.getMonth() + 1}/${d.getDate()}</span> <b>${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}</b></div>
        <div class="clip-sub">${esc(c.tag)} · ${mb(c.size)}${c.addr ? ' · ' + esc(c.addr) : ''}</div>
        <div class="clip-actions">${dl}<button data-act="share">공유</button><button data-act="del" class="del">삭제</button></div>
      </div>
      <button class="lockbtn ${c.locked ? 'on' : ''}" data-act="lock" aria-label="잠금 보호 켜기/끄기">${c.locked ? LOCK : UNLOCK}</button>
    </div>`;
  }).join('');
}

async function onAction(e) {
  const btn = e.target.closest('[data-act]');
  if (!btn) return;
  const id = btn.closest('.clip').dataset.id;
  const c = clips.find((x) => x.id === id);
  if (!c) return;
  const act = btn.dataset.act;
  try {
    if (act === 'lock') await setLocked(id, !c.locked);
    if (act === 'del') {
      if (c.locked) { toast('잠긴 영상은 잠금을 푼 뒤 삭제할 수 있어요'); return; }
      if (btn.dataset.confirm !== '1') { btn.dataset.confirm = '1'; btn.textContent = '한 번 더 누르면 삭제'; setTimeout(() => { btn.dataset.confirm = ''; btn.textContent = '삭제'; }, 3000); return; }
      await deleteClip(id); toast('삭제했어요');
    }
    if (act === 'share') {
      if (!Capacitor.isNativePlatform()) { toast('공유는 설치된 앱에서 할 수 있어요'); return; }
      toast('공유할 파일을 준비하고 있어요…');
      const uri = await prepareShareFile(c);
      await Share.share({ title: '블랙박스 영상', files: [uri] });
    }
    if (act === 'play') {
      const v = $('player-video');
      v.src = await playableSrc(c);
      $('player').classList.remove('hidden');
      v.play().catch(() => {});
    }
  } catch (err) { if (!String(err?.message).includes('cancel')) toast('오류: ' + err.message); }
}

export function initLibrary() {
  onClips((list) => { clips = [...list].sort((a, b) => b.start - a.start); render(); });
  settings.onChange((k) => k === 'limitMB' && render());
  $('clip-list').addEventListener('click', onAction);
  $('filters').addEventListener('click', (e) => {
    const b = e.target.closest('button'); if (!b) return;
    filter = b.dataset.f;
    [...$('filters').children].forEach((x) => x.classList.toggle('on', x === b));
    render();
  });
  $('player-close').onclick = () => { const v = $('player-video'); v.pause(); v.removeAttribute('src'); v.load(); $('player').classList.add('hidden'); };
}
