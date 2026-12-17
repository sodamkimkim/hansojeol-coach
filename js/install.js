// 앱 설치. Phones get the steps for their browser right away: Chrome may hold back its own install offer until
// the page has been used a while, and iPhone never has one. When Chrome does offer, the bar gets an install button.
// The 앱 설치 button in the header brings the bar back at any time.
import { $, toast } from './common.js';

const KEY = 'hc-install-closed';
const DONE = 'hc-installed';
const ua = navigator.userAgent;
const standalone = () => matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;
const ios = /iPhone|iPad|iPod/.test(ua) || (/Macintosh/.test(ua) && navigator.maxTouchPoints > 1);
const android = /Android/.test(ua);
const kakao = /KAKAOTALK/i.test(ua);
const inApp = kakao || /NAVER\(inapp|Instagram|FBAN|FBAV|Line\/|DaumApps|everytimeApp|; wv\)/i.test(ua);
const WHY = '홈 화면에 앱으로 설치하면 바로 열리고, 인터넷이 없어도 연습할 수 있어요.';

function get(k) { try { return localStorage.getItem(k); } catch (e) { return null; } }
function put(k, v) { try { localStorage.setItem(k, v); } catch (e) { /* private mode */ } }
const closedRecently = () => Date.now() - Number(get(KEY) || 0) < 30 * 864e5;

// how to install by hand in this browser
export function installSteps(u = ua, onIos = ios) {
  if (/KAKAOTALK|NAVER\(inapp|Instagram|FBAN|FBAV|Line\/|DaumApps|everytimeApp|; wv\)/i.test(u)) {
    return onIos
      ? '카카오톡 같은 앱 안의 화면에서는 설치가 안 돼요. ‘사파리로 열기’를 누르거나, 아래쪽 메뉴(⋯ 또는 공유)에서 ‘Safari로 열기’를 고르세요.'
      : '카카오톡 같은 앱 안의 화면에서는 설치가 안 돼요. ‘크롬으로 열기’를 누르거나, 메뉴(⋮)에서 ‘다른 브라우저로 열기’를 고르세요.';
  }
  if (onIos) {
    if (/CriOS|FxiOS|EdgiOS/.test(u)) return '주소창 옆 공유 버튼(네모에 화살표) → ‘홈 화면에 추가’를 누르세요. 메뉴에 없으면 사파리로 열어 주세요.';
    return '사파리의 공유 버튼(네모에 화살표, 안 보이면 ⋯ 버튼 안) → ‘홈 화면에 추가’를 누르세요.';
  }
  if (/Android/.test(u)) {
    if (/SamsungBrowser/.test(u)) return '오른쪽 아래 메뉴(≡) → ‘현재 페이지 추가’ → ‘홈 화면’을 누르세요.';
    if (/Firefox/.test(u)) return '오른쪽 위 메뉴(⋮) → ‘설치’(또는 ‘홈 화면에 추가’)를 누르세요.';
    return '크롬 오른쪽 위 메뉴(⋮) → ‘앱 설치’(또는 ‘홈 화면에 추가’) → ‘설치’를 누르세요.';
  }
  if (/Chrome\/|Edg\//.test(u)) return '주소창 오른쪽의 설치 아이콘을 누르거나, 브라우저 메뉴에서 ‘설치’를 찾아 누르세요.';
  if (/Safari\//.test(u) && /Macintosh/.test(u)) return '사파리 메뉴의 파일 → ‘Dock에 추가’를 누르세요.';
  return '크롬·엣지·사파리로 열면 앱으로 설치할 수 있어요.';
}

// a link that leaves the in-app browser for a real one
function escapeLink() {
  if (!inApp) return null;
  if (android) {
    const u = location.href.replace(/^https?:\/\//, '').replace(/#.*$/, '');
    return { href: `intent://${u}#Intent;scheme=https;package=com.android.chrome;end`, label: '크롬으로 열기' };
  }
  if (ios && kakao) return { href: `kakaotalk://web/openExternal?url=${encodeURIComponent(location.href.replace(/#.*$/, ''))}`, label: '사파리로 열기' };
  return null;
}

let deferred = null;

function show(msg, { button = false, link = null } = {}) {
  $('installMsg').textContent = msg;
  $('installBtn').hidden = !button;
  const a = $('installLink');
  a.hidden = !link;
  if (link) { a.href = link.href; a.textContent = link.label; }
  $('installBar').hidden = false;
}
function hide() { $('installBar').hidden = true; }
const showSteps = () => show(`${WHY} ${installSteps()}`, { link: escapeLink() });
const showOffer = () => show(`${WHY} 아래 버튼을 누르면 바로 설치돼요.`, { button: true });

async function prompt() {
  const e = deferred;
  if (!e) return;
  deferred = null;
  try { await e.prompt(); await e.userChoice; } catch (err) { /* dismissed */ }
  hide();
}

export function initInstall() {
  if (standalone()) {
    put(DONE, '1');
    // installed: ask the browser to keep saved songs and lyrics even when space runs low
    navigator.storage?.persist?.().catch(() => {});
    return;
  }
  const open = $('installOpen');
  open.hidden = false;
  const offer = (e) => {
    e.preventDefault();
    deferred = e;
    if (!closedRecently() || !$('installBar').hidden) showOffer();
  };
  window.addEventListener('beforeinstallprompt', offer);
  // an offer that came before this module ran (index.html keeps it)
  if (self.__installPrompt) { offer(self.__installPrompt); self.__installPrompt = null; }
  window.addEventListener('appinstalled', () => {
    deferred = null;
    put(DONE, '1');
    hide();
    toast('설치했어요! 홈 화면의 한소절 코치로 열면 돼요.');
  });
  $('installBtn').addEventListener('click', prompt);
  open.addEventListener('click', () => {
    if (deferred) { prompt(); return; }
    showSteps();
    $('installBar').scrollIntoView({ block: 'nearest', behavior: 'smooth' });
  });
  $('installClose').addEventListener('click', () => { put(KEY, String(Date.now())); hide(); });
  // phones: say how right away, unless closed recently or already installed once
  if (!deferred && (ios || android || inApp) && !closedRecently() && !get(DONE)) showSteps();
}
