// 녹화 보관함: 목록, 재생, 잠금, 공유, 삭제
import { Share } from '@capacitor/share';
import { Capacitor } from '@capacitor/core';
import { onClips, setLocked, deleteClip, usage, marksIn } from './store.js';
import { openPlayer, initPlayer } from './player.js';
import { editClip } from './editor.js';
import { settings } from './settings.js';
import { toast, esc } from './ui.js';
import { prepareShareFile } from './media.js';

const $ = (id) => document.getElementById(id);
const pad = (n) => String(n).padStart(2, '0');
let filter = 'all';
let selecting = false;
const picked = new Set();
let clips = [];
let shown = [];
const LOCK = '<svg class="ic" viewBox="0 0 24 24"><rect x="5" y="11" width="14" height="10" rx="2"/><path d="M8 11V7a4 4 0 0 1 8 0v4"/></svg>';
const UNLOCK = '<svg class="ic" viewBox="0 0 24 24"><rect x="5" y="11" width="14" height="10" rx="2"/><path d="M8 11V7a4 4 0 0 1 7.7-1.5"/></svg>';
const CHECK = '<svg class="ic" viewBox="0 0 24 24" style="width:18px;height:18px;stroke-width:3"><path d="M5 12l5 5L20 7"/></svg>';
const I_REPORT = '<svg class="ic" viewBox="0 0 24 24"><path d="M5 21V4h11l-1.5 4L16 12H5"/></svg>';
const I_SHARE = '<svg class="ic" viewBox="0 0 24 24"><circle cx="18" cy="5" r="2.5"/><circle cx="6" cy="12" r="2.5"/><circle cx="18" cy="19" r="2.5"/><path d="M8.2 10.8l7.6-4.4M8.2 13.2l7.6 4.4"/></svg>';
const I_DEL = '<svg class="ic" viewBox="0 0 24 24"><path d="M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13"/></svg>';
const PLAY = '<svg class="ic" viewBox="0 0 24 24" style="color:#fff"><path d="M8 5v14l11-7z"/></svg>';
const mb = (b) => (b >= 1024 * 1048576 ? (b / 1073741824).toFixed(1) + 'GB' : (b / 1048576).toFixed(b > 100 * 1048576 ? 0 : 1) + 'MB');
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
  shown = clips.filter((c) => filter === 'all' || (filter === 'locked' ? c.locked : filter === 'mark' ? marksIn(c).length || c.tag === '위반' : c.start >= today));
  const list = $('clip-list');
  updateBar();
  if (!shown.length) { list.innerHTML = '<div class="empty">아직 녹화된 영상이 없어요</div>'; return; }
  list.innerHTML = shown.map((c) => {
    const d = new Date(c.start);
    const days = Math.floor((today - startOfDay(c.start)) / 86400000);
    const dl = ''; // 목록의 '신고 N일 남음'은 사용자 요청으로 뺌(신고편집 화면 안내는 유지)
    const mk = marksIn(c);
    const vt = mk.length || c.tag === '위반' ? `<span class="vtag">위반${mk.length > 1 ? ' ' + mk.length : ''}</span>` : '';
    const on = picked.has(c.id);
    const check = selecting ? `<button class="check ${on ? 'on' : ''}" data-act="pick" aria-label="선택">${on ? CHECK : ''}</button>` : '';
    return `<div class="clip ${c.locked ? 'locked' : ''} ${on ? 'picked' : ''} ${vt ? 'violation' : ''}" data-id="${esc(c.id)}">${check}
      <button class="thumb" data-act="play" aria-label="재생">${PLAY}<span class="dur">${pad(Math.floor((c.dur || 0) / 60))}:${pad((c.dur || 0) % 60)}</span></button>
      <div class="clip-info">
        <div class="clip-time"><span class="muted" style="font-size:12px">${d.getMonth() + 1}/${d.getDate()}</span> <b>${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}</b></div>
        <div class="clip-sub">${esc(c.tag)} · ${mb(c.size)}${c.addr ? ' · ' + esc(c.addr) : ''}</div>
        ${selecting ? `<div class="clip-actions">${vt}${dl}</div>` : `<div class="clip-actions">${vt}${dl}<span class="acts"><button data-act="report" class="ib" aria-label="신고">${I_REPORT}</button><button data-act="share" class="ib" aria-label="공유">${I_SHARE}</button><button data-act="del" class="ib del" aria-label="삭제">${I_DEL}</button></span></div>`}
      </div>
      ${selecting ? (c.locked ? `<span class="lockbtn on" aria-label="잠금됨">${LOCK}</span>` : '') : `<button class="lockbtn ${c.locked ? 'on' : ''}" data-act="lock" aria-label="잠금 보호 켜기/끄기">${c.locked ? LOCK : UNLOCK}</button>`}
    </div>`;
  }).join('');
}

function updateBar() {
  for (const id of [...picked]) if (!clips.some((c) => c.id === id)) picked.delete(id);
  $('select-bar').classList.toggle('hidden', !selecting);
  $('btn-select').classList.toggle('on', selecting);
  $('btn-select').textContent = selecting ? '완료' : '선택';
  const lockedN = clips.filter((c) => picked.has(c.id) && c.locked).length;
  $('sel-count').textContent = `${picked.size}개 선택` + (lockedN ? ` (잠금 ${lockedN})` : '');
  const del = $('sel-del');
  del.disabled = picked.size === 0;
  del.classList.remove('confirm'); del.dataset.confirm = ''; del.textContent = '삭제';
  $('sel-all').textContent = shown.length && shown.every((c) => picked.has(c.id)) ? '선택 해제' : '전체 선택';
}

async function deletePicked() {
  const del = $('sel-del');
  const lockedN = clips.filter((c) => picked.has(c.id) && c.locked).length;
  if (del.dataset.confirm !== '1') {
    del.dataset.confirm = '1'; del.classList.add('confirm');
    del.textContent = lockedN ? `잠금 ${lockedN}개 포함, 한 번 더` : '한 번 더 누르면 삭제';
    clearTimeout(deletePicked.t);
    deletePicked.t = setTimeout(updateBar, 3500);
    return;
  }
  const ids = [...picked]; const n = ids.length;
  del.disabled = true; del.textContent = '삭제 중…';
  for (const id of ids) { await deleteClip(id); picked.delete(id); }
  selecting = false;
  render();
  toast(`${n}개 영상을 삭제했어요`);
}

async function onAction(e) {
  const clipEl = e.target.closest('.clip');
  if (selecting && clipEl) {
    const id = clipEl.dataset.id;
    picked.has(id) ? picked.delete(id) : picked.add(id);
    render();
    return;
  }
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
    if (act === 'play') await openPlayer(c);
    if (act === 'report') { window.dispatchEvent(new CustomEvent('go-tab', { detail: 'editor' })); const m = marksIn(c)[0]; await editClip(c.id, m != null ? { a: Math.max(0, m - 10), b: m + 10 } : null); }
  } catch (err) { if (!String(err?.message).includes('cancel')) toast('오류: ' + err.message); }
}

/** 뒤로 가기: 선택 모드면 끝내기 */
export function exitSelecting() {
  if (!selecting) return false;
  selecting = false; picked.clear(); render();
  return true;
}

export function initLibrary() {
  onClips((list) => { clips = [...list].sort((a, b) => b.start - a.start); render(); });
  settings.onChange((k) => (k === 'limitMB' || k === 'deadline') && render());
  $('clip-list').addEventListener('click', onAction);
  $('btn-select').onclick = () => { selecting = !selecting; picked.clear(); render(); };
  $('sel-all').onclick = () => {
    const all = shown.length && shown.every((c) => picked.has(c.id));
    shown.forEach((c) => (all ? picked.delete(c.id) : picked.add(c.id)));
    render();
  };
  $('sel-del').onclick = () => deletePicked().catch((err) => toast('삭제 오류: ' + err.message));
  $('filters').addEventListener('click', (e) => {
    const b = e.target.closest('button'); if (!b) return;
    filter = b.dataset.f;
    [...$('filters').children].forEach((x) => x.classList.toggle('on', x === b));
    render();
  });
  initPlayer();
}
