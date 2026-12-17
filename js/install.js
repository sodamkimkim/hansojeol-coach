// "앱으로 설치": Android/desktop Chrome get an install button; iPhone and iPad get the steps for 홈 화면에 추가.
import { $, toast } from './common.js';

const KEY = 'hc-install-closed';
const standalone = () => matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;
const ios = /iPhone|iPad|iPod/.test(navigator.userAgent) || (/Macintosh/.test(navigator.userAgent) && navigator.maxTouchPoints > 1);
const inApp = /KAKAOTALK|NAVER\(inapp|Instagram|FBAN|FBAV|Line\//i.test(navigator.userAgent);

function closedRecently() {
  try { return Date.now() - Number(localStorage.getItem(KEY) || 0) < 30 * 864e5; } catch (e) { return false; }
}
function show(msg, canInstall) {
  if (closedRecently()) return;
  $('installMsg').textContent = msg;
  $('installBtn').hidden = !canInstall;
  $('installBar').hidden = false;
}
function hide() { $('installBar').hidden = true; }

export function initInstall() {
  if (standalone()) {
    // installed: ask the browser to keep saved songs and lyrics even when space runs low
    navigator.storage?.persist?.().catch(() => {});
    return;
  }
  let deferred = null;
  const offer = (e) => {
    e.preventDefault();
    deferred = e;
    show('홈 화면에 설치하면 앱처럼 바로 열리고, 인터넷이 없어도 연습할 수 있어요.', true);
  };
  window.addEventListener('beforeinstallprompt', offer);
  // an offer that came before this module ran (index.html keeps it)
  if (self.__installPrompt) { offer(self.__installPrompt); self.__installPrompt = null; }
  window.addEventListener('appinstalled', () => { deferred = null; hide(); toast('설치했어요! 홈 화면의 한소절 코치로 열면 돼요.'); });
  $('installBtn').addEventListener('click', async () => {
    if (!deferred) return;
    const e = deferred;
    deferred = null;
    try { await e.prompt(); await e.userChoice; } catch (err) { /* dismissed */ }
    hide();
  });
  $('installClose').addEventListener('click', () => { try { localStorage.setItem(KEY, String(Date.now())); } catch (e) { /* private mode */ } hide(); });
  if (inApp) show('지금은 앱 안의 브라우저로 열려 있어요. 메뉴에서 ‘다른 브라우저로 열기’를 눌러 크롬이나 사파리로 열면 마이크와 설치가 잘 돼요.', false);
  else if (ios) show('홈 화면에 추가하면 앱처럼 쓸 수 있고 저장한 곡·가사도 오래 남아요. 사파리의 공유 버튼(네모에 화살표) → ‘홈 화면에 추가’를 누르세요.', false);
}
