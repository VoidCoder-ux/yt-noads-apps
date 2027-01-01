// ==UserScript==
// @name         YT NoAds (Safari)
// @description  YouTube ve YouTube Music reklamsiz; yayin tarihi, resim-icinde-resim. Uygulamasiz surum.
// @version      1.48.2
// @match        https://m.youtube.com/*
// @match        https://www.youtube.com/*
// @match        https://music.youtube.com/*
// @run-at       document-start
// @inject-into  page
// @noframes
// @grant        none
// @updateURL    https://raw.githubusercontent.com/VoidCoder-ux/yt-noads-apps/main/YTNoAds.user.js
// @downloadURL  https://raw.githubusercontent.com/VoidCoder-ux/yt-noads-apps/main/YTNoAds.user.js
// ==/UserScript==

// URETILMIS DOSYA - elle duzenlemeyin. Kaynak: YTNoAds/*.js, YTMusic/music.js
// (tools/build-userscript.js).
(function () {
    'use strict';
    if (!/(^|[.])youtube[.]com$/.test(location.hostname)) return;
    var KEY = '_' + Math.random().toString(36).slice(2, 14);
    var NS = {};
    try { Object.defineProperty(window, KEY, { value: NS }); } catch (e) {}
    var YT = Object.freeze({ quality: 1080, sponsor: false, hardwareCodec: true, key: KEY });

    // ---- YTNoAds/background.js ----
    (function (YT, NS) {
/*
 * Arka planda ve ekran kilitliyken calma (YTM NoAds 1.0-1.8'de music.js'in
 * icindeydi; 1.43 / 1.9'dan beri iki uygulamanin ortak dosyasi).
 *
 *   1. Gorunurluk kalkani: sayfa gizlendigini ogrenmiyor, durdurmuyor.
 *   2. Arka plana geciste WebKit'in durdurdugu goruntulu sarkiyi / videoyu
 *      surdurme.
 *
 * YouTube uygulamasinda Ayarlar > "Ekran kilitliyken calmaya devam et" kapaliysa
 * bu dosya hic enjekte edilmiyor (BrowserModel.installScripts).
 *
 * Sayfanin kendi dunyasinda ve belge basinda calisiyor; ILK sirada olmali:
 * kalkan, YouTube'un betikleri gorunurluk dinleyicilerini kurmadan once yerinde
 * olmali.
 */
(function () {
    'use strict';

    if (typeof YT !== 'object' || typeof NS !== 'object' || NS.backgroundInstalled) return;
    if (!/(^|\.)youtube\.com$/.test(location.hostname)) return;
    NS.backgroundInstalled = true;

    NS.visibilityBlocked = 0;   // tani: sayfaya ulastirilmayan gizlenme olayi
    NS.backgrounded = false;    // gercekten gizli mi (document.hidden hep false)

    // ---------------------------------------------------------------
    // 1. Gorunurluk kalkani
    // ---------------------------------------------------------------
    //
    // YouTube Music ucretsiz hesapta arka planda calmayi kendisi engelliyor:
    // sayfa gizlenince sarkiyi durdurup basa sariyor. Olculdu (2026-12-13,
    // gercek music.youtube.com): calan sarki gizlenme olayindan sonra
    // "paused, sure NaN, 0. saniye, mediaSession paused". Kalkanla ayni olay
    // sonrasi sarki ilerlemeye devam etti (10 -> 18 sn).
    //
    // Sayfaya her zaman "gorunursun" deniyor ve gizlenme olaylari sayfanin
    // dinleyicilerine ulasmadan durduruluyor. Ozellikler prototipte: tarayici
    // gizlenmeyi kendi icinde tutuyor, okuma her zaman bu getter'dan geciyor.
    // Tarayicinin gercek gorunurlugu (kalkandan once aliniyor): 1b icin.
    var realVisibility = (function () {
        try {
            var d = Object.getOwnPropertyDescriptor(Document.prototype, 'visibilityState');
            return d && typeof d.get === 'function' ? d.get : null;
        } catch (e) { return null; }
    })();
    function reallyHidden() {
        if (!realVisibility) return false;
        try { return realVisibility.call(document) === 'hidden'; } catch (e) { return false; }
    }

    function visible(proto, name, value) {
        try {
            Object.defineProperty(proto, name, { configurable: true, get: function () { return value; } });
        } catch (e) { /* yoksay */ }
    }
    visible(Document.prototype, 'hidden', false);
    visible(Document.prototype, 'webkitHidden', false);
    visible(Document.prototype, 'visibilityState', 'visible');
    visible(Document.prototype, 'webkitVisibilityState', 'visible');

    // Yakalama asamasinda, en once kurulan dinleyici: YouTube'unkiler hic
    // calismiyor. `blur` yalnizca pencerenin kendisine geldiginde (uygulama
    // arka plana) durduruluyor; ogelerin odak kaybi (arama kutusu) dokunulmuyor.
    ['visibilitychange', 'webkitvisibilitychange', 'pagehide', 'freeze', 'blur'].forEach(function (type) {
        var stop = function (event) {
            if (type === 'blur' && event.target !== window && event.target !== document) return;
            if (type === 'visibilitychange') noteVisibility();
            event.stopImmediatePropagation();
            NS.visibilityBlocked++;
        };
        window.addEventListener(type, stop, true);
        document.addEventListener(type, stop, true);
    });

    // ---------------------------------------------------------------
    // 2. Arka plana geciste WebKit'in durdurdugu sarki (YTM 1.3)
    // ---------------------------------------------------------------
    //
    // Kullanici: "bazen arka plana gecince duruyor, kilit ekranindan baslatinca
    // caliyor". Sebep sayfa degil WebKit'in kendisi (WebKit kaynagi,
    // MediaSessionManagerIOS.mm): iOS'ta GORUNTU + SES iceren ortam
    // (VideoAudio) uygulama arka plana gecince ya da ekran kilitlenince
    // kesintiye ugratilip duraklatiliyor (BackgroundProcessPlaybackRestricted,
    // SuspendedUnderLockPlaybackRestricted). Yalnizca ses olan sarki (Audio)
    // bu kurala girmiyor: "bazen" bu. Muzik klibi olan sarkilar duruyor.
    //
    // Ayni kaynakta: gizli sayfada sesli calmayi BASLATMAK kullanici hareketi
    // istiyor, AMA calma bittikten sonraki 10 sn icinde surdurmeye izin var
    // (isWithinGracePeriodForResumingPlaybackInBackground) ve iOS'ta kesinti
    // sirasindaki play() reddedilmiyor (InterruptedPlaybackNotPermitted yok).
    // Kilit ekranindaki "oynat" da ayni yoldan calisiyor.
    //
    // Yani: duraklama gizlenmeyle ayni anda geldiyse (kullanicinin dokunusu
    // olmadan) sarki hemen yeniden baslatiliyor. Gizlenme basina bir kez;
    // sonradan kilit ekranindan duraklatilan sarkiya dokunulmuyor.
    //
    // 1.4: 1.3'te pencere 3 sn'ydi; ekrani kilitleyip hemen duraklatan (ya da
    // kulakligi cikaran) kullanicinin sarkisi yeniden basliyordu (telefonda
    // ~2 sn'de olculdu). WebKit'in duraklatmasi ile gizlenme telefonda 0,25 sn
    // icinde geliyor: pencere 0,5 sn. Ayrica kilit ekrani dugmesi sayfanin
    // mediaSession isleyicisinden geciyor; o da dokunus sayiliyor.
    var PAIR_BEFORE = 500;    // ms: duraklama gizlenmeden en fazla bu kadar once
    var PAIR_AFTER = 500;     // ms: ya da en fazla bu kadar sonra
    var GESTURE_MS = 1000;    // ms: dokunustan sonraki duraklama kullanicinin
    var hiddenAt = 0;
    var resumedThisHide = false;
    var pausedAt = 0;
    var pausedEl = null;
    var gestureAt = 0;
    // 1.5: iOS gecisteki kendi duraklatmasini hatirliyor ve uygulama acilinca
    // sarkiyi kendisi baslatiyor. Arada biz surdurmus, kullanici da kilit
    // ekranindan duraklatmissa bu yanlis: uygulamayi acinca sarki kendi kendine
    // caliyordu (telefonda olculdu; play() cagrisi yok, olay gorunurlukten
    // ~5 ms once). O duraklatma burada tutuluyor ve geri konuyor.
    var held = null;
    var returnedAt = 0;
    var HOLD_MS = 2000;            // donusten sonra iOS'un baslatmasi beklenen sure
    NS.heldPauses = 0;             // tani
    NS.pauseHeld = false;          // adblock.js: takilma kurtarma calistirmasin
    NS.backgroundResumes = 0;      // tani: surdurulen sarki
    NS.backgroundResumeError = ''; // tani: play() reddedildiyse sebebi

    function isMedia(el) {
        return !!el && (el.tagName === 'VIDEO' || el.tagName === 'AUDIO');
    }

    /**
     * Arka planda surdurulecek ogeler. YouTube Music'te hepsi; YouTube'da
     * yalnizca izleme sayfasindaki sesli video: akistaki onizleme ve surekli
     * basa donen Short, ekran kilitliyken calmasin.
     */
    function keeps(el) {
        if (location.hostname === 'music.youtube.com') return true;
        return /^\/(watch|live\/)/.test(location.pathname || '') && !el.muted;
    }

    function noteVisibility() {
        NS.backgrounded = reallyHidden();
        if (NS.backgrounded) {
            if (!hiddenAt) {
                hiddenAt = Date.now();
                returnedAt = 0;
                resumedThisHide = false;
                setTimeout(tryResume, 250);
            }
        } else {
            if (hiddenAt) {
                returnedAt = Date.now();
                // adblock.js kendi gorunurluk dinleyicisini bu kalkan yuzunden
                // goremiyor: donuste takilan oynaticiyi kurtarma 1,5 sn yerine
                // 4 sn bekliyordu (2026-12-25, olculdu).
                try { if (NS.pageReturned) NS.pageReturned(); } catch (e) { /* yoksay */ }
            }
            hiddenAt = 0;
        }
    }

    function release() {
        held = null;
        NS.pauseHeld = false;
    }

    /** iOS'un baslattigi sarkiyi kullanicinin biraktigi gibi duraklat. */
    function holdPause(el, tries) {
        if (held !== el || el.paused) return;
        if (reallyHidden()) {
            // Gorunurluk birkac ms sonra geliyor. Gelmiyorsa donus degil
            // (resim icinde resim dugmesi): kullanici baslatmis.
            if (tries < 10) setTimeout(function () { holdPause(el, tries + 1); }, 50);
            else release();
            return;
        }
        if (returnedAt && Date.now() - returnedAt > HOLD_MS) { release(); return; }
        held = null;
        NS.pauseHeld = true;
        NS.heldPauses++;
        gestureAt = Date.now();     // bu duraklama geri alinmasin
        var player = document.getElementById('movie_player');
        try {
            if (player && typeof player.pauseVideo === 'function') player.pauseVideo();
            else el.pause();
        } catch (e) { /* yoksay */ }
        // Oynatici "yukleniyor"da (durum 3) kaliyor ve 4 sn sonra adblock.js
        // onu takili sanip calistiriyordu; kucuk bir sarma "duraklatildi"ya
        // getiriyor (olculdu).
        setTimeout(function () {
            if (!NS.pauseHeld || !el.paused) return;
            try {
                if (player && typeof player.seekTo === 'function') player.seekTo(el.currentTime + 0.1, true);
            } catch (e) { /* yoksay */ }
        }, 300);
    }

    // Sayfanin ya da bizim baslatmamiz play() ile; iOS'unki degil.
    try {
        var mediaProto = window.HTMLMediaElement && window.HTMLMediaElement.prototype;
        var nativePlay = mediaProto && mediaProto.play;
        if (typeof nativePlay === 'function') {
            mediaProto.play = function () {
                release();
                return nativePlay.apply(this, arguments);
            };
        }
    } catch (e) { /* yoksay */ }

    function tryResume() {
        var el = pausedEl;
        if (!el || resumedThisHide || !hiddenAt) return;
        var gap = pausedAt - hiddenAt;
        if (gap < -PAIR_BEFORE || gap > PAIR_AFTER) return;
        if (!reallyHidden() || !el.paused || el.ended || !keeps(el)) return;
        resumedThisHide = true;
        pausedEl = null;
        NS.backgroundResumes++;
        var fail = function (err) { NS.backgroundResumeError = String((err && err.name) || err); };
        try {
            var p = el.play();
            if (p && typeof p.catch === 'function') p.catch(fail);
        } catch (e) { fail(e); }
    }

    /** Uygulamanin kendi duraklatmasi (uyku zamanlayicisi) geri alinmasin. */
    NS.userPause = function () {
        gestureAt = Date.now();
        pausedEl = null;
    };

    ['touchend', 'click', 'keydown'].forEach(function (type) {
        window.addEventListener(type, function () { gestureAt = Date.now(); held = null; }, true);
    });
    // Kilit ekrani / denetim merkezi / kulaklik dugmesi: YouTube Music'in
    // kaydettigi "pause" isleyicisi cagriliyor (olculdu). WebKit'in kendi
    // kesintisi bu yoldan gelmiyor.
    try {
        var sessionProto = window.MediaSession && window.MediaSession.prototype;
        var setHandler = sessionProto && sessionProto.setActionHandler;
        if (typeof setHandler === 'function') {
            sessionProto.setActionHandler = function (action, handler) {
                if ((action !== 'pause' && action !== 'stop') || typeof handler !== 'function') {
                    return setHandler.call(this, action, handler);
                }
                return setHandler.call(this, action, function () {
                    gestureAt = Date.now();
                    pausedEl = null;
                    return handler.apply(this, arguments);
                });
            };
        }
    } catch (e) { /* yoksay */ }
    document.addEventListener('pause', function (event) {
        var el = event.target;
        if (!isMedia(el)) return;
        var now = Date.now();
        var byUser = gestureAt && now - gestureAt < GESTURE_MS;
        if (hiddenAt && !el.ended && (byUser || resumedThisHide)) held = el;
        if (byUser) {
            pausedEl = null;     // kullanici kendisi duraklatti
            return;
        }
        pausedAt = now;
        pausedEl = el;
        setTimeout(tryResume, 250);
    }, true);
    document.addEventListener('playing', function (event) {
        if (!isMedia(event.target)) return;
        pausedEl = null;
        if (held === event.target) holdPause(event.target, 0);
    }, true);
})();

    })(YT, NS);

    // ---- YTNoAds/ui.js ----
    (function (YT, NS) {
/*
 * Yuzer dugmeler icin ortak altyapi (su an yalnizca pip.js kullaniyor).
 *
 * Bu dosya, PiP dugmesini calistirirken pahaliya ogrendigimiz uc dersi tek
 * yerde tutuyor. Yeni bir dugme eklerken bunlarin tekrar kesfedilmesi
 * gerekmesin diye:
 *
 *   1. innerHTML KULLANILMAZ. YouTube Trusted Types uyguluyor; o politika
 *      altinda innerHTML'e atama TypeError firlatiyor ve dugme DOM'a hic
 *      eklenmiyor. Simgeler DOM API'leriyle ciziliyor.
 *
 *   2. Stiller tek tek ve !important ile konuyor. cssText tek blok olarak
 *      ayrisiyor; icindeki bir bildirim gecersizse sessizce dusuyor. `bottom`
 *      boyle duserse position:fixed oge statik konumuna, yani uzun bir sayfada
 *      gorunur alanin cok altina oturuyor. Her degerin duz bir yedegi var.
 *
 *   3. Dugme YouTube'un alt gezinme cubugunun ustune kaldiriliyor, yoksa
 *      "Siz" sekmesini kapatiyor.
 *
 * Ayrica dugmelerin ust uste binmemesi burada cozuluyor: her dugme bir `slot`
 * aliyor, 0 en altta.
 */
(function () {
    'use strict';

    if (typeof YT !== 'object' || typeof NS !== 'object' || NS.ui) return;

    // Yalnizca YouTube'da (pip.js ve adblock.js ile ayni kapi). Bu dosya
    // kendisi DOM'a dokunmuyor ama Google giris sayfasina global birakmasin.
    if (!/(^|\.)youtube\.com$/.test(location.hostname)) return;

    var SIZE = 46;      // dugme capi
    var GAP = 10;       // dugmeler arasi bosluk
    var EDGE = 14;      // ekran kenarindan bosluk

    function set(el, prop, value) {
        try { el.style.setProperty(prop, value, 'important'); } catch (e) { /* yoksay */ }
    }

    /**
     * Onek eslesmesi bilincli: `/watch` ve `/watch_videos` (oynatma listesi
     * akisi) ikisi de izleme sayfasi sayiliyor. `/live/<kimlik>` (1.32) de
     * izleme sayfasi: canli yayin baglantilari orada aciliyor; onceki surumde
     * PiP dugmesi ve yatay tam ekran orada calismiyordu.
     */
    function onWatchPage() {
        var path = location.pathname || '';
        return path.indexOf('/watch') === 0 || path.indexOf('/live/') === 0;
    }

    // Olcum onbellegi. getBoundingClientRect yerlesimi senkron hesaplatiyor;
    // onceki surum dugme gorunurken HER SANIYE ve donme animasyonundaki her
    // resize olayinda olcuyordu. Artik cubuk degisince (baska oge, boyut
    // degisimi - ResizeObserver) ya da gorunum alani degisince, en fazla
    // BAR_MAX_AGE'de bir. Cubuk kaydirmayla boyut degistirmeden kayabildigi
    // icin sure siniri da var.
    var BAR_MAX_AGE = 3000;   // ms
    var barNode = null;
    var barHeight = 0;
    var barMeasuredAt = 0;
    var barDirty = true;
    var barObserver = typeof ResizeObserver === 'function'
        ? new ResizeObserver(function () { barDirty = true; })
        : null;

    if (typeof window.addEventListener === 'function') {
        window.addEventListener('resize', function () { barDirty = true; }, true);
    }

    /**
     * YouTube'un alt gezinme cubugunun (Ana Sayfa / Shorts / Abonelikler / Siz)
     * yuksekligi. Cubuk yoksa ya da ekranin altina sabitlenmemisse 0.
     */
    function bottomBarHeight() {
        var bar = document.querySelector(
            'ytm-pivot-bar-renderer, ytm-pivot-bar, .pivot-bar'
        );
        if (bar !== barNode) {
            if (barObserver) {
                barObserver.disconnect();
                if (bar) {
                    try { barObserver.observe(bar); } catch (e) { /* yoksay */ }
                }
            }
            barNode = bar;
            barDirty = true;
        }
        var now = Date.now();
        // ResizeObserver yoksa (eski WebKit, testler) her seferinde olculuyor.
        if (barObserver && !barDirty && now - barMeasuredAt < BAR_MAX_AGE) return barHeight;

        barDirty = false;
        barMeasuredAt = now;
        barHeight = 0;
        if (!bar || typeof bar.getBoundingClientRect !== 'function') return 0;

        var r = bar.getBoundingClientRect();
        if (!r.height) return 0;
        if (r.bottom < window.innerHeight - 4) return 0;   // kaymis, hesaba katma
        barHeight = Math.round(r.height);
        return barHeight;
    }

    /**
     * Ekran yatay mi?
     *
     * Mobil site yatayda oynaticiyi ekranin tamamina buyutuyor ve alt gezinme
     * cubugunu kaldiriyor (2026-09-12'de gercek sayfada olculdu: 812x375
     * gorunum alaninda oynatici 797x352, cubuk yok). O durumda yuzer bir dugme
     * videonun ve YouTube'un kendi kontrollerinin uzerine biniyor: olculen
     * konumda PiP dugmesi tam ekran dugmesiyle CAKISIYORDU — merkezler arasi
     * 28px, yaricaplar toplami 47px.
     *
     * Bunu tam ekran API'siyle anlamak mumkun degil: YouTube buyutmeyi CSS ile
     * yapiyor, `document.fullscreenElement` ve `webkitPresentationMode` bos
     * kaliyor (ayni olcumde dogrulandi).
     *
     * Olcum yok, yerlesim hesaplatmiyor: dongu saniyede bir calisiyor.
     *
     * Gorunum alani yetmiyor (1.32): dikeyde klavye acilinca (yorum yazarken)
     * yukseklik genisligin altina dusebiliyor ve sayfa yatay saniliyordu; ust
     * cubuk kaybolup oynatici ekrani kaplayabiliyordu. Artik cihaz da dikey
     * DEGIL demeli. Cihaz yonu yalnizca ikinci sart: iPad'de bolunmus ekranda
     * cihaz yatayken pencere dikey olabiliyor; orada yine pencereye bakiliyor.
     */
    function deviceOrientation() {
        try {
            var o = window.screen && window.screen.orientation;
            var type = o && typeof o.type === 'string' ? o.type : '';
            if (type.indexOf('landscape') === 0) return 'landscape';
            if (type.indexOf('portrait') === 0) return 'portrait';
        } catch (e) { /* yoksay */ }
        var angle = window.orientation;
        if (typeof angle === 'number') return angle === 90 || angle === -90 ? 'landscape' : 'portrait';
        return '';
    }

    function isLandscape() {
        return window.innerWidth > window.innerHeight && deviceOrientation() !== 'portrait';
    }

    /**
     * spec: { id, label, slot, draw(btn), onClick(event) }
     *
     * `draw` simgeyi cizmek icin cagriliyor; icinde innerHTML kullanmayin,
     * ui.set ve document.createElement yeterli.
     *
     * `onClick` SENKRON olmali. Araya await/setTimeout girerse iOS kullanici
     * hareketi belirtecini dusuruyor ve PiP gibi izne bagli islemler sessizce
     * basarisiz oluyor.
     */
    function button(spec) {
        var btn = document.getElementById(spec.id);
        if (btn) return btn;
        if (!document.body) return null;

        btn = document.createElement('button');
        btn.id = spec.id;
        btn.type = 'button';
        btn.setAttribute('aria-label', spec.label);

        set(btn, 'position', 'fixed');
        set(btn, 'top', 'auto');
        set(btn, 'left', 'auto');
        set(btn, 'right', EDGE + 'px');
        set(btn, 'bottom', EDGE + 'px');          // yedek, place() gunceller
        set(btn, 'width', SIZE + 'px');
        set(btn, 'height', SIZE + 'px');
        set(btn, 'display', 'none');
        set(btn, 'align-items', 'center');
        set(btn, 'justify-content', 'center');
        set(btn, 'padding', '0');
        set(btn, 'margin', '0');
        set(btn, 'border', 'none');
        set(btn, 'border-radius', (SIZE / 2) + 'px');
        set(btn, 'background', 'rgba(0,0,0,.72)');
        set(btn, 'color', '#fff');
        set(btn, 'box-shadow', '0 2px 10px rgba(0,0,0,.45)');
        set(btn, 'z-index', '2147483647');
        set(btn, '-webkit-tap-highlight-color', 'transparent');

        spec.draw(btn);
        btn.addEventListener('click', function (event) {
            event.preventDefault();
            event.stopPropagation();
            spec.onClick(event);
        }, true);

        document.body.appendChild(btn);
        return btn;
    }

    /**
     * Dugmeyi gorunur/gizli yapar ve dikey yerine oturtur.
     * slot 0 en altta, her slot bir dugme boyu yukari.
     *
     * Saniyede bir cagriliyor, bu yuzden iki kural var:
     *
     *   * Gizli dugme icin alt cubuk OLCULMUYOR. getBoundingClientRect
     *     yerlesimi senkron hesaplatiyor; onceki surumde bir kez video
     *     acildiktan sonra ana akista kaydirirken bile her saniye bu oluyordu
     *     ve kaydirma periyodik olarak takiliyordu.
     *   * Stil yalnizca DEGISINCE yaziliyor. Her turda ayni degeri yazmak bile
     *     stili gecersiz kiliyor ve karede ikinci bir yerlesim hesabina yol
     *     aciyordu.
     */
    // Dugme basina son yazilan konum/gorunum. Ogenin uzerinde sayfaya acik bir
    // alan (btn.__ytPlaced) yerine kapanista.
    var placed = typeof WeakMap === 'function' ? new WeakMap() : null;

    function place(btn, visible, slot) {
        if (!btn) return;
        var last = placed ? placed.get(btn) : btn.__placed;
        if (!last) {
            last = {};
            if (placed) placed.set(btn, last); else btn.__placed = last;
        }

        if (visible) {
            var base = EDGE + bottomBarHeight() + (slot || 0) * (SIZE + GAP);
            if (last.base !== base) {
                set(btn, 'bottom', base + 'px');                               // yedek
                set(btn, 'bottom', 'calc(' + base + 'px + env(safe-area-inset-bottom))');
                last.base = base;
            }
        }

        var display = visible ? 'flex' : 'none';
        if (last.display !== display) {
            set(btn, 'display', display);
            last.display = display;
        }
    }

    /** Kutu cizmek icin kisayol (simgeler bunlardan olusuyor). */
    function box(styles) {
        var el = document.createElement('span');
        for (var prop in styles) {
            if (Object.prototype.hasOwnProperty.call(styles, prop)) {
                set(el, prop, styles[prop]);
            }
        }
        return el;
    }

    // ---------------------------------------------------------------
    // Yatayda surukleyici izleme
    // ---------------------------------------------------------------
    //
    // Kullanici ekran goruntusu (1.22, iPhone 13, yatay): YouTube'un ust
    // cubugu (logo, arama, menu) gorunur kaliyor ve videoyu asagi itiyordu.
    //
    // 2026-09-30'da gercek m.youtube.com'da, iPhone 13'un yatay WebView
    // boyutunda (750x370) olculdu. Uc kural birlikte sorumlu:
    //   * ytm-mobile-topbar-renderer: sabit konumlu, 48px.
    //   * .player-container { top: 48px } - oynatici cubugun altina itiliyor.
    //     Cubugu gizlemek YETMEDI: oynatici yine 48'den basliyordu.
    //   * yatayda .player-size { padding-bottom: calc(56.25% - 96px) } -
    //     oynatici yuksekligi GENISLIKTEN hesaplaniyor: 750*0.5625-96 = 326.
    //     Cubuk gidince de 326'da kaliyordu.
    // Ucu gecersiz kilininca oynatici 750x370 (ekranin tamami), video
    // 580x326'dan 658x370'e cikti: yukseklik tam ekran, alan %29 fazla.
    //
    // Yalnizca yatay + izleme sayfasinda. Dikeye donunce sinif kalkiyor,
    // arama ve menu geri geliyor - orijinal uygulamanin tam ekrani gibi.
    // Uygulamanin kendi arac cubugu ContentView.immersive ile ayni kosulda
    // gizleniyor.

    var IMMERSIVE_CLASS = 'yt-noads-immersive';
    var IMMERSIVE_STYLE = 'yt-noads-immersive-css';
    var IMMERSIVE_CSS = [
        'html.yt-noads-immersive ytm-mobile-topbar-renderer,',
        'html.yt-noads-immersive header.mobile-topbar-header { display: none !important; }',
        'html.yt-noads-immersive ytm-app { padding-top: 0 !important; }',
        'html.yt-noads-immersive .player-container,',
        'html.yt-noads-immersive .player-container.sticky-player { top: 0 !important; }',
        'html.yt-noads-immersive .player-container .player-size,',
        'html.yt-noads-immersive ytm-watch .player-size {',
        '  padding-bottom: 0 !important; height: 100vh !important; }'
    ].join('\n');

    // Durum bir degiskende, siniftan OKUNMUYOR. 1.23 durumu sinifin kendisinden
    // okuyordu: YouTube <html>'in sinif listesini yeniden yazarsa (tema
    // degisimi gibi) "kapali" sanip her seferinde resize tetikliyordu.
    var immersiveOn = false;

    /**
     * Surukleyici modu ac/kapat. Durum degismediyse hicbir sey yapmiyor:
     * saniyede bir cagriliyor ve her seferinde stil hesaplatmamali.
     *
     * Stil <style>.textContent ile ekleniyor - adblock.js'in reklam CSS'iyle
     * ayni yol. Trusted Types yalnizca script turunden hedefleri (innerHTML,
     * script metni) koruyor; stil ogesinin metni onlardan degil.
     */
    function immersive(on) {
        var root = document.documentElement;
        if (!root || !root.classList) return;
        on = !!on;
        if (on === immersiveOn) {
            // Sinif disaridan silindiyse sessizce geri koy; oynatici zaten
            // bu boyutta, resize gerekmiyor.
            if (on && !root.classList.contains(IMMERSIVE_CLASS)) {
                root.classList.toggle(IMMERSIVE_CLASS, true);
            }
            return;
        }
        immersiveOn = on;

        if (on && !document.getElementById(IMMERSIVE_STYLE)) {
            var style = document.createElement('style');
            style.id = IMMERSIVE_STYLE;
            style.textContent = IMMERSIVE_CSS;
            (document.head || root).appendChild(style);
        }
        root.classList.toggle(IMMERSIVE_CLASS, on);

        // Oynatici kendi boyutunu yeniden olcsun. Degisiklik cogu zaman bir
        // resize olayinin ICINDE yapiliyor (dondurme); oynatici o olayi bizden
        // once islemis olabilir. Sonraki turda bir kez daha tetikleniyor;
        // durum artik ayni oldugu icin dongu olusmuyor.
        setTimeout(function () {
            try { window.dispatchEvent(new Event('resize')); } catch (e) { /* yoksay */ }
        }, 0);
    }

    NS.ui = {
        set: set,
        box: box,
        button: button,
        place: place,
        onWatchPage: onWatchPage,
        isLandscape: isLandscape,
        immersive: immersive,
        isImmersive: function () { return immersiveOn; },
        bottomBarHeight: bottomBarHeight
    };
})();

    })(YT, NS);

    // ---- YTNoAds/adblock.js ----
    (function (YT, NS) {
/*
 * YouTube reklam temizleyici (iOS / WKWebView).
 *
 *   1. Player cevabindaki reklam alanlarini JSON seviyesinde siler.
 *   2. Sayfadaki reklam kutularini CSS ile gizler.
 *   3. Yine de baslayan bir video reklamini otomatik atlar (yedek katman).
 *   4. "Reklam engelleyiciler izin verilmiyor" uyarisini kaldirir.
 *   5. Cozunurlugu 1080p ile sinirlar (bkz. "Cozunurluk tavani").
 *   6. Kalite kaybi olmadiginda donanim kodegini (H.264) tercih eder (bkz.
 *      "Donanim kodegi").
 *
 * Android surumundeki adblock.js ile ayni mantik. Farklar: tavan 720p degil
 * 1080p ve kisa kenara gore olculuyor; H.264 tercihi Android'in FORCE_H264'u
 * gibi kosulsuz degil, VP9'un gerektigi videoda geri cekiliyor.
 */
(function () {
    'use strict';

    if (typeof YT !== 'object' || typeof NS !== 'object' || NS.adblockInstalled) return;

    // Yalnizca YouTube'da calis. Kullanici scriptleri WebView'in yukledigi HER
    // sayfaya enjekte ediliyor — Google giris sayfalari dahil. Orada ne
    // JSON.parse'i yamalamak ne de DOM'a dokunmak isimiz.
    if (!/(^|\.)youtube\.com$/.test(location.hostname)) return;

    // Tani icin: dongu sayaci ve son hata. pip.js'te ogrendigimiz ders —
    // setInterval icindeki bir istisna sessizce yutuluyor ve disaridan
    // "yuklu: evet" gorunurken hicbir sey calismiyor olabiliyor.
    NS.adblockTicks = 0;
    NS.adblockError = '';
    NS.adSeeks = 0;     // sonuna sarilarak atlanan reklam
    NS.adSped = 0;      // hizlandirilan reklam (SSAI ya da uzunluk bilinmiyor)
    NS.adHeld = 0;      // ne sarilan ne hizlandirilan (canli yayin, hiz tutmadi)
    NS.adRate = 0;      // son hizlandirmada tutan hiz
    NS.reelAdsDropped = 0;   // Shorts akisindan cikarilan reklam Short'u
    NS.adFreeRequests = 0;   // reklamsiz istenen video (bkz. "Beklemesiz istek")

    // ---------------------------------------------------------------
    // 1. Player cevabini temizle
    // ---------------------------------------------------------------

    // Bu anahtarlar KOKTE ve asagidaki NESTED zarflarinin icinde silinir —
    // derine inen bir tarama yapilmiyor. Derinde kalmis bir reklam alani
    // aranirken buraya degil, NESTED listesine bakin.
    var AD_KEYS = [
        'adPlacements',
        'playerAds',
        'adSlots',
        'adBreakHeartbeatParams',
        'adServingDataEntity',
        'adsEngagementPanelRenderer',
        'importantForAds'
    ];

    /**
     * Metinde AD_KEYS'ten herhangi biri geciyor mu?
     *
     * Onceki surumde bu gecit yalnizca iki anahtari elle kontrol ediyordu, yani
     * `adSlots` ya da `importantForAds` tasiyan bir XHR cevabi hic
     * temizlenmiyordu. Listeyi tek kaynaktan turetiyoruz ki AD_KEYS'e bir
     * anahtar eklemek yeterli olsun.
     */
    function hasAdKey(text) {
        for (var i = 0; i < AD_KEYS.length; i++) {
            if (text.indexOf(AD_KEYS[i]) >= 0) return true;
        }
        return text.indexOf(REEL_AD_MARK) >= 0;
    }

    /**
     * Shorts akisindaki reklam Short'lari (1.32). reel_watch_sequence
     * cevabinin `entries` dizisinde siradan bir Short gibi duruyorlar; tek
     * isaretleri command.reelWatchEndpoint.adClientParams.isAd (uBlock
     * Origin'in YouTube kurali da bu isarete bakiyor). Anahtar silmek yetmiyor,
     * kaydin kendisi listeden cikariliyor; kaydirinca bir sonraki Short geliyor.
     */
    var REEL_AD_MARK = 'adClientParams';

    function isReelAd(entry) {
        var command = entry && entry.command;
        var endpoint = command && command.reelWatchEndpoint;
        var params = endpoint && endpoint.adClientParams;
        return !!(params && params.isAd && params.isAd !== 'false');
    }

    function dropReelAds(obj) {
        var entries = obj.entries;
        if (!Array.isArray(entries) || !entries.length) return;
        var kept = [];
        for (var i = 0; i < entries.length; i++) {
            if (!isReelAd(entries[i])) kept.push(entries[i]);
        }
        if (kept.length === entries.length) return;
        try {
            obj.entries = kept;
            NS.reelAdsDropped += entries.length - kept.length;
        } catch (e) { /* yoksay */ }
    }

    /**
     * Bastaki JSON boslugunu (bosluk, sekme, satir sonu) atlayip ilk karakter.
     *
     * Onceki surum `raw.replace(/^\s+/, '')` kullaniyordu: bu, yalnizca ilk
     * karaktere bakmak icin megabaytlik cevabin TAMAMINI kopyaliyordu.
     */
    function firstJsonChar(text) {
        for (var i = 0; i < text.length; i++) {
            var c = text.charCodeAt(i);
            if (c !== 32 && c !== 9 && c !== 10 && c !== 13) return text.charAt(i);
        }
        return '';
    }

    function stripKeys(obj) {
        for (var i = 0; i < AD_KEYS.length; i++) {
            if (AD_KEYS[i] in obj) {
                try { delete obj[AD_KEYS[i]]; } catch (e) { /* yoksay */ }
            }
        }
    }

    // Asil videonun uzunlugu (sn), kimlige gore. Yedek atlama katmani "reklam
    // mi, asil video mu" ayrimini bununla yapiyor (bkz. canSeekPastAd).
    // Reklam videolarinin kendi cevaplari kendi kimlikleri altina yaziliyor,
    // asil videonunkini ezmiyor.
    var lengths = Object.create(null);
    var lengthOrder = [];

    /**
     * Video kimligine gore tutulan haritalar sayfa omru boyunca yasiyor;
     * Shorts kaydirirken saatte yuzlerce kimlik birikiyordu. En eski kayit
     * siliniyor (en fazla MAP_LIMIT).
     */
    var MAP_LIMIT = 200;

    function remember(map, order, key, value) {
        if (!(key in map)) {
            order.push(key);
            if (order.length > MAP_LIMIT) delete map[order.shift()];
        }
        map[key] = value;
    }

    function rememberLength(obj) {
        var details = obj.videoDetails;
        if (!details || typeof details.videoId !== 'string') return;
        var seconds = Number(details.lengthSeconds);
        if (seconds > 0) remember(lengths, lengthOrder, details.videoId, seconds);
    }

    /**
     * YouTube API cevabi mi (player, next, browse)? Hepsinde bu alanlardan
     * biri var. Sayfanin TUM JSON.parse cagrilari (ayarlar, mesajlar,
     * localStorage) buradan geciyor; ilgisiz JSON'dan reklam adli bir anahtar
     * silinmesin ve bosuna is yapilmasin.
     */
    function looksLikeInnertube(obj) {
        return 'responseContext' in obj || 'streamingData' in obj ||
            'playabilityStatus' in obj || 'videoDetails' in obj;
    }

    function clean(obj) {
        if (!looksLikeInnertube(obj)) return;
        stripKeys(obj);
        dropReelAds(obj);
        rememberLength(obj);
        // Once kirp, sonra yayinla: tani ekranindaki format ozeti oynaticinin
        // gordugu listeyi gostersin.
        limitFormats(obj);
        publish(obj);
    }

    /**
     * Oynatici cevabiyla ilgilenen baska bir modul varsa haber ver (formats.js).
     * Reklam temizlemeyle ilgisi yok; ayni yakalama noktasini ikinci kez
     * kurmamak icin buradan cagriliyor.
     */
    function publish(obj) {
        if (!obj.streamingData) return;
        var hook = NS.onPlayerResponse;
        if (typeof hook !== 'function') return;
        try { hook(obj); } catch (e) { /* yoksay */ }
    }

    // ---------------------------------------------------------------
    // Cozunurluk tavani (1080p)
    // ---------------------------------------------------------------
    //
    // Tani ekrani (2026-09) 390x219'luk satir ici oynaticida 3840x2160 VP9
    // gosterdi: YouTube mobil sitede oynatici boyutuna bakmadan 4K secebiliyor.
    // Telefonda farki gorunmeyen bu akis bellegi (sayfa sureci olduruluyor),
    // veriyi ve pili bosuna harciyor.
    //
    // Iki yol, birbirinin yedegi (Android surumundeki gibi):
    //   * Oynatici cevabindaki format listesinden tavanin ustundekiler
    //     cikariliyor; otomatik kalite onlari hic goremiyor.
    //   * YouTube akisi giderek kendi SABR protokoluyle sunuyor ve orada listeyi
    //     kirpmak yetmeyebilir: oynatici ayrica tavani asmayan bir kaliteye
    //     kilitleniyor (bkz. "Kalite secimi").
    //
    // Olcu KISA kenar: dikey video (Shorts) 1080x1920 da 1080p sayilmali.

    var selectedLimit = Number(YT.quality);
    var MAX_SHORT_SIDE = [0, 360, 480, 720, 1080].indexOf(selectedLimit) >= 0 ? selectedLimit : 1080;

    NS.capTrimmed = 0;   // tavanin ustunde format cikarilan cevap

    /** Video formatinin kisa kenari; ses formatinda 0. */
    function shortSide(format) {
        var width = Number(format && format.width) || 0;
        var height = Number(format && format.height) || 0;
        return width && height ? Math.min(width, height) : height;
    }

    function withinCap(format) {
        return MAX_SHORT_SIDE === 0 || shortSide(format) <= MAX_SHORT_SIDE;
    }

    function hasVideo(format) {
        return shortSide(format) > 0;
    }

    // ---------------------------------------------------------------
    // Donanim kodegi (VP9/AV1 yerine H.264/HEVC)
    // ---------------------------------------------------------------
    //
    // iPhone 13'un A15 yongasinda video cozucu HEVC, H.264, MPEG-4 Part 2,
    // ProRes ve Motion JPEG destekliyor; VP9 ve AV1 listede YOK (AV1 donanim
    // destegi ilk kez A17 Pro'da geldi). WebKit VP9'u yine de oynatiyor ama
    // YAZILIMLA: sabit islevli cozucu bosta dururken is CPU'ya biniyor.
    //
    // Tani ekraninin "VP9 kare dusurmeden oynuyor" olcumu bunu gizliyordu:
    // bedeli kare kaybi degil, pil ve isi. Uzun izlemede fark eden sey bu.
    //
    // KALITE KAYBI YOK kurali (1.24): bir VP9/AV1 akisi yalnizca AYNI ya da
    // DAHA YUKSEK cozunurlukte donanim kodegiyle bir akis varsa cikariliyor.
    // 1.21-1.23 bunu kontrol etmiyordu ve kalite tavani denetimi iki hata
    // buldu (test-codec.js'te ikisi de sabit):
    //   * H.264'u 720p'de biten, 1080p'si yalnizca VP9 olan videoda 1080p
    //     atiliyor, video 720p'ye dusuyordu.
    //   * Yalnizca VP9 sunulan videoda liste korunuyordu ama asagidaki
    //     isTypeSupported yamasi yine "VP9 yok" diyordu: oynatici ya hata
    //     veriyor ya 360p'lik tek parca akisa dusuyordu.
    // Artik VP9 gereken videoda (listede VP9 kaldiysa) yamalar da o video
    // icin VP9'a izin veriyor.
    //
    // Tavan "sinirsiz" (0) secildiginde tercih tamamen kapali: 1080p ustu
    // yalnizca VP9/AV1 olarak var.

    // vp09/vp9/vp08/vp8, av01/av1 ve Dolby Vision AV1 (dav1). HEVC'nin Dolby
    // Vision bicimleri (dvh1, dvhe) donanimda cozuluyor, listede yok.
    var SOFTWARE_CODEC = /\b(vp0?9|vp0?8|av01|av1|dav1)\b/i;

    var preferHardware = YT.hardwareCodec !== false &&
        MAX_SHORT_SIDE > 0 && MAX_SHORT_SIDE <= 1080;

    NS.codecTrimmed = 0;                        // VP9/AV1 cikarilan cevap
    NS.codecKept = 0;                           // VP9 gerektigi icin izin verilen cevap
    NS.codecForced = preferHardware ? 1 : 0;    // tercih etkin mi

    // VP9/AV1 gereken videolar (kimlik -> true). Kimligi olmayan cevap icin
    // son karar ayrica tutuluyor. Izin vermekte comert davraniliyor: yanlis
    // izin yalnizca pil harcar, yanlis ret videoyu oynatmaz.
    var softwareNeeded = Object.create(null);
    var softwareOrder = [];
    var lastSoftwareNeeded = false;

    // Video basina, kalite seviyesi -> gereken bit hizi (bit/sn; ortalama,
    // yoksa tepe). Kalite kilidi baglantinin tasiyabilecegi en iyi seviyeyi
    // bununla seciyor (bkz. "Bant genisligi").
    var bitrates = Object.create(null);
    var bitrateOrder = [];

    function codecsOf(format) {
        var mime = (format && format.mimeType) || '';
        var match = /codecs="([^"]*)"/.exec(mime);
        return match ? match[1] : mime;
    }

    /** Yazilimla cozulen VIDEO akisi. Ses akislarina bakilmiyor. */
    function isSoftwareVideo(format) {
        return hasVideo(format) && SOFTWARE_CODEC.test(codecsOf(format));
    }

    /**
     * Listeden yalnizca KAYIPSIZ cikarilabilen VP9/AV1 akislari atiliyor:
     * kisa kenari, en iyi donanim akisininkine esit ya da kucuk olanlar.
     * Daha yuksek cozunurluklu VP9 kaliyor (tavanin altinda olmak sartiyla).
     */
    function dropSoftware(list) {
        var bestHardware = 0;
        for (var i = 0; i < list.length; i++) {
            if (hasVideo(list[i]) && !isSoftwareVideo(list[i])) {
                bestHardware = Math.max(bestHardware, shortSide(list[i]));
            }
        }
        if (!bestHardware) return list;
        return list.filter(function (f) {
            return !isSoftwareVideo(f) || shortSide(f) > bestHardware;
        });
    }

    function limitFormats(obj) {
        var streaming = obj.streamingData;
        if (!streaming || typeof streaming !== 'object') return;
        var capped = false;
        var recoded = false;
        var needsSoftware = false;

        ['adaptiveFormats', 'formats'].forEach(function (key) {
            var original = streaming[key];
            if (!Array.isArray(original)) return;
            var list = original;

            // 1) Cozunurluk tavani
            var kept = list.filter(withinCap);
            if (kept.length !== list.length && kept.some(hasVideo)) {
                list = kept;
                capped = true;
            }

            // 2) Donanim kodegi. Ses akislari (Opus dahil) KORUNUYOR: ses
            //    cozumu ucuz, ve hepsini atmak sesi tamamen kaldirabilirdi.
            if (preferHardware) {
                var hardware = dropSoftware(list);
                if (hardware.length !== list.length) {
                    list = hardware;
                    recoded = true;
                }
                if (list.some(isSoftwareVideo)) needsSoftware = true;
            }

            // Yalnizca degistiyse yaziliyor: donmus bir nesneye bosuna
            // yazmak istisna atabilir.
            if (list !== original) streaming[key] = list;
        });

        if (capped) NS.capTrimmed++;
        if (recoded) NS.codecTrimmed++;

        var details = obj.videoDetails;
        var id = details && typeof details.videoId === 'string' ? details.videoId : '';

        if (preferHardware) {
            if (id) remember(softwareNeeded, softwareOrder, id, needsSoftware);
            lastSoftwareNeeded = needsSoftware;
            if (needsSoftware) NS.codecKept++;
        }

        // Kalan (kirpilmis, kodegi secilmis) video akislarinin seviye basina
        // en yuksek bit hizi. Ayni seviyede 30 ve 60 kare varsa buyugu:
        // tutucu tarafta kalsin.
        if (id && Array.isArray(streaming.adaptiveFormats)) {
            var rates = Object.create(null);
            streaming.adaptiveFormats.forEach(function (f) {
                if (!hasVideo(f) || typeof f.quality !== 'string') return;
                var rate = Number(f.averageBitrate) || Number(f.bitrate) || 0;
                if (rate > (rates[f.quality] || 0)) rates[f.quality] = rate;
            });
            remember(bitrates, bitrateOrder, id, rates);
        }
    }

    /**
     * Su an VP9/AV1'i reddetmeli miyiz? Izlenen video ya da en son gelen
     * oynatici cevabi VP9 gerektiriyorsa HAYIR. (Oynatici kodek sorusunu
     * adres cubugu degismeden once sorabiliyor; ikisinden biri yeterli.)
     */
    function denySoftware() {
        if (lastSoftwareNeeded) return false;
        var id = currentVideoId();
        return !(id && softwareNeeded[id]);
    }

    // --- Yamalar yerlesik gibi gorunsun --------------------------------------
    //
    // Yerine konan islevler anonimdi: `JSON.parse.name === ""` ve
    // `JSON.parse.toString()` kaynagimizi ("scrub") gosteriyordu (1.29
    // denetimi, node'da dogrulandi). Reklam engelleyici tespiti bunu tek
    // satirla gorebilirdi. Ad, uzunluk ve toString yerlesiginkiyle ayni.
    // Sinir: Function.prototype.toString.call(fn) ile bakan bir kontrol yine
    // farki gorur; onu da kapatmak global toString'i sarmak demek (daha riskli).
    var nativeFnToString = Function.prototype.toString;

    function disguise(wrapper, original) {
        try {
            var source = nativeFnToString.call(original);
            Object.defineProperty(wrapper, 'name', { value: original.name, configurable: true });
            Object.defineProperty(wrapper, 'length', { value: original.length, configurable: true });
            Object.defineProperty(wrapper, 'toString', {
                value: function toString() { return source; },
                writable: true, configurable: true
            });
        } catch (e) { /* yalnizca gorunus; yamayi etkilemez */ }
        return wrapper;
    }

    // Ikinci katman: YouTube akisi giderek kendi SABR protokoluyle sunuyor ve
    // orada format listesini kirpmak yetmiyor (ayni sebeple kalite kilidi var).
    // Kodekleri "desteklenmiyor" gosterince oynatici onlari hic secmiyor —
    // Android surumundeki FORCE_H264 ile ayni yontem. YouTube kodekleri her
    // video yuklenisinde yeniden soruyor (2026-10-06, gercek sayfada olculdu):
    // video basina izin (denySoftware) bu yuzden ise yariyor.
    //
    // Yalnizca VIDEO kodek dizeleri reddediliyor; ses tarafi serbest.
    if (preferHardware) {
        [window.ManagedMediaSource, window.MediaSource].forEach(function (MS) {
            if (!MS || typeof MS.isTypeSupported !== 'function') return;
            try {
                var originalIsType = MS.isTypeSupported;
                var nativeSupported = originalIsType.bind(MS);
                MS.isTypeSupported = disguise(function (type) {
                    if (typeof type === 'string' && SOFTWARE_CODEC.test(type) && denySoftware()) return false;
                    return nativeSupported(type);
                }, originalIsType);
            } catch (e) {
                NS.adblockError = 'isTypeSupported yamalanamadi: ' + e.message;
            }
        });

        if (window.HTMLMediaElement && HTMLMediaElement.prototype &&
                typeof HTMLMediaElement.prototype.canPlayType === 'function') {
            try {
                var nativeCanPlay = HTMLMediaElement.prototype.canPlayType;
                HTMLMediaElement.prototype.canPlayType = disguise(function (type) {
                    if (typeof type === 'string' && SOFTWARE_CODEC.test(type) && denySoftware()) return '';
                    return nativeCanPlay.call(this, type);
                }, nativeCanPlay);
            } catch (e) {
                NS.adblockError = 'canPlayType yamalanamadi: ' + e.message;
            }
        }
    }

    // Player cevabi bazen dogrudan, bazen bir zarfin icinde gelir.
    var NESTED = ['playerResponse', 'player_response', 'response', 'watchNextResponse',
        'reelWatchSequenceResponse'];

    /**
     * Temizlik hicbir zaman sayfanin kendi JSON okumasini KIRMAMALI. clean()
     * donmus ya da tuhaf bir nesnede istisna atarsa JSON.parse'in kendisi
     * istisna atmis gibi gorunuyor ve izleme sayfasi bozuluyordu. Hata tani
     * ekranina yaziliyor, nesne oldugu gibi donuyor.
     */
    function safeClean(obj) {
        try {
            clean(obj);
        } catch (e) {
            NS.adblockError = 'temizlik: ' + ((e && (e.name + ': ' + e.message)) || String(e));
        }
    }

    function scrub(data) {
        if (!data || typeof data !== 'object') return data;

        safeClean(data);

        for (var i = 0; i < NESTED.length; i++) {
            var inner;
            try { inner = data[NESTED[i]]; } catch (e) { inner = null; }
            if (inner && typeof inner === 'object') safeClean(inner);
        }

        // Bazi uc noktalar dizi dondurur: [{playerResponse: {...}}, ...]
        //
        // Tum elemanlar geziliyor. Onceki surumde aciklamasiz bir `j < 16`
        // siniri vardi ve 16. elemandan sonrasi temizlenmiyordu; maliyet
        // korkusu yersizdi cunku scrub derine inmiyor — eleman basina yalnizca
        // kok ve NESTED'deki zarf anahtarlari kontrol ediliyor.
        if (Array.isArray(data)) {
            for (var j = 0; j < data.length; j++) scrub(data[j]);
        }

        return data;
    }

    // JSON.parse yamasi — youtubei/v1/player cevaplari buradan geciyor.
    //
    // Her yama try/catch icinde: biri basarisiz olursa (orn. sayfa JSON'u
    // dondurmus olsa) diger katmanlar ve asagidaki CSS/atlama bolumleri yine
    // kurulsun. Onceki surumde bu ikisi korumasizdi ve bir istisna tum
    // reklam engellemeyi sessizce iptal ediyordu.
    var nativeParse = JSON.parse;
    try {
        JSON.parse = disguise(function (text, reviver) {
            return scrub(nativeParse.call(this, text, reviver));
        }, nativeParse);
    } catch (e) {
        NS.adblockError = 'JSON.parse yamalanamadi: ' + e.message;
    }

    // --- Beklemesiz istek (1.43) ----------------------------------------------
    //
    // Reklamlari cevaptan silmek yetmiyordu: YouTube'un video sunucusu reklamin
    // oynatilmasini bekliyor ve oynaticiya "sonra gel" diyordu (/videoplayback
    // cevabindaki NextRequestPolicy.backoff_time_ms). 2026-12-25'te olculdu:
    // reklamli videolar 4-20 sn gec basliyordu, reklamsizlar ~1 sn'de. Kalite
    // kilidiyle ilgisi yok (kilit kapaliyken de ayni).
    //
    // Istekte adPlaybackContext.pyv olunca YouTube reklam atamiyor, bekletme de
    // gelmiyor (yt-dlp'nin use_ad_playback_context ayari ayni isaret). Ayni
    // videoda iki cevap karsilastirildi: formatlar, altyazi, oynatma ayarlari ve
    // izleme gecmisi adresleri ayni; yalnizca reklam alanlari yok. YouTube
    // Premium hesapta yuksek bit hizli formatlar kaybolabilir (yt-dlp notu).
    //
    // YouTube Music'te bekletme yok (olculdu: sonraki sarki 0,5-1,5 sn): orada
    // istege dokunulmuyor. Govde sikistirilarak gittigi icin fetch'te degil,
    // nesne metne cevrilirken ekleniyor.
    function askWithoutAds(value) {
        var request = value && typeof value === 'object' && (value.playerRequest || value);
        var context = request && request.playbackContext;
        if (!context || !context.contentPlaybackContext || context.adPlaybackContext) return;
        context.adPlaybackContext = { pyv: true };
        NS.adFreeRequests++;
    }

    if (location.hostname !== 'music.youtube.com') {
        try {
            var nativeStringify = JSON.stringify;
            JSON.stringify = disguise(function (value) {
                try { askWithoutAds(value); } catch (e) { /* donmus nesne: istek oldugu gibi gitsin */ }
                return nativeStringify.apply(this, arguments);
            }, nativeStringify);
        } catch (e) {
            NS.adblockError = 'JSON.stringify yamalanamadi: ' + e.message;
        }
    }

    // fetch() ile alinan cevaplar JSON.parse'a ugramadan cozulebiliyor.
    try {
        if (window.Response && Response.prototype && Response.prototype.json) {
            var nativeJson = Response.prototype.json;
            Response.prototype.json = disguise(function () {
                return nativeJson.call(this).then(scrub);
            }, nativeJson);
        }
    } catch (e) {
        NS.adblockError = 'Response.json yamalanamadi: ' + e.message;
    }

    // XMLHttpRequest.responseText da JSON.parse'i atlayabiliyor: cevabi
    // okundugu anda temizleyip onbellege aliyoruz.
    //
    // Yalnizca TAMAMLANMIS cevap (readyState 4). Onceki surum yuklenirken de
    // (readyState 3) her okumada buyuyen metni bastan tariyor ve basarisiz bir
    // parse deniyordu: parca parca okunan buyuk cevapta O(n^2) is. Onbellek de
    // XHR nesnesine sayfaya acik alanlar olarak yaziliyordu; artik WeakMap.
    var xhrCache = typeof WeakMap === 'function' ? new WeakMap() : null;
    try {
        var xhrProto = XMLHttpRequest.prototype;
        var textDescriptor = Object.getOwnPropertyDescriptor(xhrProto, 'responseText');
        if (textDescriptor && textDescriptor.get && xhrCache) {
            Object.defineProperty(xhrProto, 'responseText', {
                configurable: true,
                enumerable: textDescriptor.enumerable,
                get: disguise(function () {
                    var raw = textDescriptor.get.call(this);
                    if (typeof raw !== 'string' || this.readyState !== 4) return raw;

                    // Onbellek EN BASTA: temiz bir cevap icin de karar
                    // saklaniyor, yoksa her okumada tum govde bastan taraniyor.
                    var cached = xhrCache.get(this);
                    if (cached && cached.raw === raw) return cached.value;

                    // Kok hem nesne hem dizi olabilir (scrub ikisini de
                    // destekliyor); bastaki bosluklar atlanir.
                    var value = raw;
                    var head = firstJsonChar(raw);
                    if ((head === '{' || head === '[') && hasAdKey(raw)) {
                        try {
                            value = JSON.stringify(scrub(nativeParse.call(JSON, raw)));
                        } catch (e) {
                            value = raw;
                        }
                    }
                    xhrCache.set(this, { raw: raw, value: value });
                    return value;
                }, textDescriptor.get)
            });
        }
    } catch (e) { /* yoksay */ }

    // Sayfa HTML'ine gomulu ilk player cevabi.
    var initialPlayerResponse;
    try {
        Object.defineProperty(window, 'ytInitialPlayerResponse', {
            configurable: true,
            get: function () { return initialPlayerResponse; },
            set: function (value) { initialPlayerResponse = scrub(value); }
        });
    } catch (e) { /* yoksay */ }

    // ---------------------------------------------------------------
    // 2. Reklam kutularini gizle
    // ---------------------------------------------------------------

    var HIDDEN = [
        // mobil arayuz (m.youtube.com — uygulamanin varsayilani)
        'ytm-promoted-video-renderer',
        'ytm-promoted-sparkles-web-renderer',
        'ytm-companion-slot',
        'ytm-carousel-ad-renderer',
        'ytm-action-companion-ad-renderer',
        'ytm-statement-banner-renderer',
        'ad-slot-renderer',
        // masaustu arayuz (iPad'de veya "masaustu site" istenirse)
        'ytd-promoted-sparkles-web-renderer',
        'ytd-promoted-sparkles-text-search-renderer',
        'ytd-promoted-video-renderer',
        'ytd-display-ad-renderer',
        'ytd-ad-slot-renderer',
        'ytd-in-feed-ad-layout-renderer',
        'ytd-banner-promo-renderer',
        'ytd-statement-banner-renderer',
        'ytd-brand-video-shelf-renderer',
        'ytd-brand-video-singleton-renderer',
        'ytd-inline-survey-renderer',
        '#masthead-ad',
        '#player-ads',
        // oynatici katmani
        '.video-ads',
        '.ytp-ad-overlay-container',
        '.ytp-ad-message-container',
        '.ytp-featured-product',
        '.ytp-suggested-action',
        // "ambient/cinematic" arka plan isigi: her karede bulanik bir kopya
        // ciziyor, telefonda bosuna pil ve GPU yakiyor.
        //
        // Mobil sayfadaki ogesi ytm-cinematic-container-renderer (1.48).
        // Videonun altindaki blur(40px) tuvaller 10 sn'de bir yenileniyor ve
        // telefonda WebKit.GPU surecini bir anligina 65 MB'tan ~380 MB'a
        // cikariyordu (2027-01-01, iPhone 13). Sinir 300 MB: iOS sureci
        // olduruyor, video MEDIA_ERR_DECODE ile kesiliyor.
        '#cinematics',
        '.ytp-cinematics',
        'ytd-cinematic-container-renderer',
        'ytm-cinematic-container-renderer',
        // "Uygulamada ac" / uygulamayi indir seritleri
        'ytm-app-promo-banner',
        '.mobile-topbar-header-app-promo-button'
    ];

    function injectCss() {
        if (document.getElementById('yt-no-ads-css')) return;
        var head = document.head || document.documentElement;
        if (!head) return;
        var style = document.createElement('style');
        style.id = 'yt-no-ads-css';
        style.textContent = HIDDEN.join(',') + '{display:none!important;}';
        head.appendChild(style);
    }

    injectCss();
    document.addEventListener('DOMContentLoaded', injectCss);

    // ---------------------------------------------------------------
    // 3. Yedek: baslayan reklami atla
    // ---------------------------------------------------------------
    //
    // Iki kademeli calisiyor:
    //   * Saniyede bir donen hafif bir dongu (dosyanin sonunda) oynaticinin
    //     degisip degismedigine bakiyor ve anti-adblock diyalogunu temizliyor.
    //     Bu dongu reklam olsun olmasin her zaman calisiyor — tur basina bir
    //     getElementById ve iki getElementsByTagName (oynatici bulunamazsa
    //     bir de querySelector).
    //   * Reklam basladiginda MutationObserver'in tetikledigi 200 ms'lik hizli
    //     dongu devreye giriyor ve reklam bitince kendini durduruyor.
    //
    // Yani "reklam yokken hicbir sorgu calismiyor" DEGIL; pahali olan hizli
    // dongu calismiyor.

    var SKIP_BUTTONS = [
        '.ytp-ad-skip-button',
        '.ytp-ad-skip-button-modern',
        '.ytp-skip-ad-button',
        '.ytp-ad-overlay-close-button',
        '.ytp-ad-survey-answer-button'
    ].join(',');

    var AD_ACTIVE = '.ad-showing, .ad-interrupting';

    var fastTimer = null;
    var observedPlayer = null;

    // Sustugumuz OGE'nin kendisi tutuluyor, bayrak degil. Bayrakla tutuldugunda
    // oynatici degistiginde (SPA gezinmesi ya da reklam oynaticisinin
    // degismesi) sesi acma islemi BASKA bir ogeye uygulaniyordu: susturulan
    // video kalici olarak sessiz kaliyor, kullanicinin kendi sustugu video ise
    // habersiz aciliyordu.
    var mutedElement = null;

    /**
     * Reklam oynaticisinin video ogesi.
     *
     * Sayfada birden fazla <video> olabiliyor (onizlemeler, reklam oynaticisi) —
     * pip.js bunu zaten biliyor. Once izlenen oynaticinin icine bakiyoruz;
     * DOM'da ilk gelen ogeyi almak yanlis videoyu sonuna sardirabiliyordu.
     */
    function playerVideo() {
        if (observedPlayer && observedPlayer.querySelector) {
            var scoped = observedPlayer.querySelector('video');
            if (scoped) return scoped;
        }
        return document.querySelector('video');
    }

    function handleAd() {
        var button = document.querySelector(SKIP_BUTTONS);
        if (button) {
            try { button.click(); } catch (e) { /* yoksay */ }
        }

        var video = playerVideo();
        if (!video) return;

        // Sonuna sarmak anlik da olsa ses cikarabiliyor; reklam boyunca kis.
        if (!video.muted) {
            video.muted = true;
            mutedElement = video;
        }

        // Reklamin metadatasi henuz gelmedi (sinif degisti, sure NaN): karar
        // hizli dongunun sonraki turunda. Onceki surum burada "sarilmayan"
        // sayiyordu; 200 ms sonra sona sarilan reklam sayaca yanlis yaziliyordu.
        // Canli yayinda sure Infinity: o NaN degil, asagida "sarilmayan" sayilir.
        if (isNaN(video.duration)) return;

        // Atlanamayan reklam: videoyu sonuna sar — yalnizca guvenliyse.
        if (canSeekPastAd(video)) {
            countEpisode('seek');
            try {
                video.currentTime = video.duration;
                var promise = video.play();
                if (promise && promise.catch) promise.catch(function () { /* yoksay */ });
            } catch (e) { /* yoksay */ }
            return;
        }

        // Sona sarmak guvenli degil (SSAI ya da asil videonun uzunlugu
        // bilinmiyor): reklam sessiz ve hizli oynatiliyor. Onceki surum burada
        // yalnizca sesi kapatip "Atla"yi bekliyordu; atlanamayan reklam sonuna
        // kadar oynuyordu. Hizlandirmak asil videodan bir sey atlamiyor, reklam
        // bitince hiz geri aliniyor.
        //
        // Canli yayinda hizlanan akis canli uca dayanip takilir: yalnizca ses
        // kapali kaliyor. "Atla" dugmesi cikinca yukarida basiliyor.
        if (isFinite(video.duration) && speedUp(video)) {
            countEpisode('sped');
        } else {
            countEpisode('held');
        }
    }

    // Buyukten kucuge. Tarayici desteklemedigi hizda istisna atabiliyor ya da
    // degeri sessizce kirpabiliyor; okunan deger yazilanla ayni olan ilk hiz
    // kullaniliyor.
    var AD_RATES = [16, 8, 4, 2];

    // Hizlandirilan OGE ve onceki hizi tutuluyor — sesteki dersin aynisi (bkz.
    // mutedElement): geri alma baska bir ogeye uygulanmamali.
    var spedElement = null;
    var spedFromRate = 1;
    var spedRate = 0;

    // YouTube hizi geri cekiyorsa onceki surum 200 ms'de bir yeniden 16x
    // deniyordu (sinirsiz): reklamda hiz titremesi ve bosuna islemci. Reklam
    // basina en fazla bu kadar deneme; reklam bitince sifirlaniyor.
    var MAX_RATE_TRIES = 3;
    var rateTries = 0;

    function speedUp(video) {
        if (spedElement !== video) {
            restoreRate();
            spedElement = video;
            spedFromRate = video.playbackRate || 1;
            spedRate = 0;
            rateTries = 0;
        }
        // YouTube hizi geri cekmis olabilir; hizli dongu her turda buraya ugruyor.
        if (spedRate && video.playbackRate === spedRate) return true;
        if (rateTries >= MAX_RATE_TRIES) return false;
        rateTries++;

        for (var i = 0; i < AD_RATES.length; i++) {
            try {
                video.playbackRate = AD_RATES[i];
            } catch (e) {
                continue;
            }
            if (video.playbackRate === AD_RATES[i]) {
                spedRate = AD_RATES[i];
                NS.adRate = spedRate;
                return true;
            }
        }
        restoreRate();
        return false;
    }

    function restoreRate() {
        if (!spedElement) return;
        var video = spedElement;
        var rate = spedRate;
        spedElement = null;
        spedRate = 0;
        // Hiz bu arada baskasi tarafindan degistirildiyse (YouTube asil videoya
        // kendi hizini koyduysa) ona dokunulmuyor.
        try {
            if (!rate || video.playbackRate === rate) video.playbackRate = spedFromRate;
        } catch (e) { /* oge kaldirilmis olabilir */ }
    }

    var SSAI_MARGIN = 2;   // sn

    /**
     * Izlenen videonun kimligi. Shorts ve gomulu oynaticida kimlik yolda:
     * yalnizca `?v=`'ye bakildiginda oralarda uzunluk hic bulunamiyor ve
     * istemci taraflı reklam da sona sarilmiyordu.
     */
    function currentVideoId() {
        var match = /^\/(?:shorts|embed|live)\/([A-Za-z0-9_-]{11})(?:\/|$)/.exec(location.pathname || '') ||
            /[?&]v=([A-Za-z0-9_-]{11})(?:&|$)/.exec(location.search || '');
        return match ? match[1] : '';
    }

    /**
     * Reklam oynarken videoyu sonuna sarmak guvenli mi?
     *
     * Istemci taraflı reklamda <video> yalnizca reklami oynatiyor; sonu,
     * reklamin sonu. Sunucu taraflı reklamda (SSAI) reklam asil videoyla AYNI
     * akisa gomulu: sona sarmak reklami degil BUTUN videoyu atlar ve siradaki
     * videoya gecilir. Onceki surum buna bakmadan sariyordu.
     *
     * Ayrim: oynayan akis asil videodan belirgin sekilde kisa mi? Asil videonun
     * uzunlugu bilinmiyorsa sarilmiyor — videoyu yanlislikla bitirmek, reklami
     * hizlandirarak gecmekten kotu.
     */
    function canSeekPastAd(video) {
        var duration = video.duration;
        if (!isFinite(duration) || duration <= 0) return false;
        var id = currentVideoId();
        var main = id ? lengths[id] : 0;
        return !!main && duration < main - SSAI_MARGIN;
    }

    // Tani sayaclari reklam basina BIR kez artiyor; hizli dongu ayni reklam
    // icin 200 ms'de bir buraya ugruyor.
    var episodeCounted = false;

    function countEpisode(kind) {
        if (episodeCounted) return;
        episodeCounted = true;
        if (kind === 'seek') {
            NS.adSeeks++;
        } else if (kind === 'sped') {
            NS.adSped++;
        } else {
            NS.adHeld++;
        }
    }

    function restoreSound() {
        if (!mutedElement) return;
        var video = mutedElement;
        mutedElement = null;
        try {
            // Kullanici reklam sirasinda YouTube'un dugmesiyle sesi kapattiysa
            // acilmiyor. Ayirt edilebiliyor (2026-10-06, gercek sayfada
            // olculdu): bizim video.muted atamamiz oynaticinin isMuted()
            // durumunu degistirmiyor, YouTube'un dugmesi (API) degistiriyor.
            var player = observedPlayer;
            if (player && typeof player.isMuted === 'function' && player.isMuted()) return;
            video.muted = false;
        } catch (e) { /* oge kaldirilmis olabilir */ }
    }

    /**
     * Reklam oynuyor mu?
     *
     * MutationObserver oynaticinin class niteligini izliyor ve YouTube o
     * niteligi surekli degistiriyor (ekrana her dokunusta kontrollerin
     * gizlenip gorunmesi dahil). Onceki surum her seferinde tum belgeyi
     * querySelector ile tariyordu. Isaret zaten izledigimiz ogenin uzerinde;
     * once oraya bakiyoruz. Oyuncu yoksa ya da DOM'dan cikmissa eski yol.
     */
    function adShowing() {
        var p = observedPlayer;
        if (p && p.classList && p.isConnected !== false) {
            return p.classList.contains('ad-showing') ||
                p.classList.contains('ad-interrupting');
        }
        return !!document.querySelector(AD_ACTIVE);
    }

    function checkForAd() {
        if (!adShowing()) {
            episodeCounted = false;
            rateTries = 0;
            if (fastTimer) {
                clearInterval(fastTimer);
                fastTimer = null;
            }
            // Once hiz: ses hizli oynayan bir akisa acilmasin.
            restoreRate();
            restoreSound();
            return;
        }
        handleAd();
        if (!fastTimer) fastTimer = setInterval(safeCheckForAd, 200);
    }

    /**
     * MutationObserver ve 200 ms'lik hizli dongu buradan giriyor. Saniyelik
     * dongudeki ders (bkz. tick) burada da gecerli: yakalanmayan bir istisna
     * gozlemcide sessizce yutuluyor, hizli dongude ise her 200 ms'de tekrar
     * ediyor ve tani ekranina hicbir sey yansimiyordu.
     */
    function safeCheckForAd() {
        try {
            checkForAd();
        } catch (e) {
            NS.adblockError = 'reklam dongusu: ' + ((e && (e.name + ': ' + e.message)) || String(e));
        }
    }

    var observer = new MutationObserver(safeCheckForAd);

    // ---------------------------------------------------------------
    // 4. Anti-adblock uyarisini kaldir
    // ---------------------------------------------------------------
    //
    // YouTube zaman zaman "Reklam engelleyiciler izin verilmiyor" diyen bir
    // diyalog aciyor ve arkadaki sayfayi kaydirilamaz hale getiriyor.

    var ENFORCEMENT_TAGS = [
        'ytm-enforcement-message-view-model',
        'ytd-enforcement-message-view-model'
    ];

    // Islenen uyari ogeleri: her biri bir kez. Gizlenen oge DOM'da kaldigi
    // icin saniyelik tur onu yine buluyor; ikinci kez "devam ettir" denmemeli
    // (yoksa kullanicinin kendi duraklatmasi da geri alinirdi).
    var handledDialogs = typeof WeakSet === 'function' ? new WeakSet() : null;
    var lastPauseAt = 0;

    document.addEventListener('pause', function (event) {
        var target = event && event.target;
        if (target && target.tagName === 'VIDEO') lastPauseAt = Date.now();
    }, true);

    function hide(el) {
        try { el.style.setProperty('display', 'none', 'important'); } catch (e) { /* yoksay */ }
    }

    function killEnforcementDialog() {
        // Saniyede bir calisiyor. getElementsByTagName WebKit'in onbellekledigi
        // canli koleksiyonu donduruyor: sayfa degismediyse (video izlerken
        // cogu zaman) sayim bedava. querySelectorAll her turda tum agaci
        // bastan tariyordu.
        var messages = [];
        for (var t = 0; t < ENFORCEMENT_TAGS.length; t++) {
            var found = document.getElementsByTagName(ENFORCEMENT_TAGS[t]);
            for (var k = 0; k < found.length; k++) messages.push(found[k]);
        }
        if (!messages.length) return;

        // DOM'dan SILMEK yerine gizleniyor. Onceki surum dugumu kopariyordu:
        // YouTube'un diyalog yoneticisi onu "acik" sanip sonraki diyaloglari
        // acamayabiliyordu, diyalog videoyu durdurduysa video duraklı kaliyordu.
        // Gizleme her turda (YouTube ogeyi kendi stiliyle yeniden gosterebilir);
        // "devam ettir" yalnizca YENI bir uyari icin.
        var fresh = false;
        for (var i = 0; i < messages.length; i++) {
            var target = messages[i].closest(
                'tp-yt-paper-dialog, ytd-popup-container, .dialog-container, ytm-modal'
            ) || messages[i];
            hide(target);
            if (handledDialogs && handledDialogs.has(target)) continue;
            if (handledDialogs) handledDialogs.add(target);
            fresh = true;
        }
        if (!fresh) return;

        var backdrop = document.querySelector('tp-yt-iron-overlay-backdrop');
        if (backdrop) hide(backdrop);

        // Diyalog body'ye kaydirma kilidi koyuyor; geri aliyoruz.
        if (document.body) document.body.style.removeProperty('overflow');
        if (document.documentElement) {
            document.documentElement.style.removeProperty('overflow');
        }

        // Diyalog videoyu son 3 sn icinde durdurduysa devam ettir (bir kez).
        var video = playerVideo();
        if (video && video.paused && Date.now() - lastPauseAt < 3000) {
            try {
                var promise = video.play();
                if (promise && promise.catch) promise.catch(function () { /* yoksay */ });
            } catch (e) { /* yoksay */ }
        }
    }

    // ---------------------------------------------------------------
    // Oynatici takibi (SPA gezinmesinde oynatici degisiyor)
    // ---------------------------------------------------------------

    function watch() {
        var player = document.getElementById('movie_player') ||
            document.querySelector('.html5-video-player');
        if (player && player !== observedPlayer) {
            observedPlayer = player;
            observer.disconnect();
            observer.observe(player, { attributes: true, attributeFilter: ['class'] });
            checkForAd();
        }
        if (player) {
            qualityTick(player);
            relockTick(player);
            stuckTick(player);
        }
        checkLongStall();
        killEnforcementDialog();
    }

    // Kalite kilidi olaylarla (loadstart, loadedmetadata, playing) konuyor;
    // saniyelik tur yalnizca yedek. Onceki surum her saniye oynaticiya
    // getVideoData + getAvailableQualityLevels soruyordu. Artik yalnizca:
    // kilit yoksa, video kaynagi ya da adres degistiyse ya da kalite
    // YouTube'a birakilacak bir sayfaya gecildiyse.
    var lastTickSrc = '';
    var lastTickPage = '';

    function qualityTick(player) {
        var video = videoOf(player);
        var src = video ? String(video.currentSrc || video.src || '') : '';
        var page = String(location.pathname || '') + String(location.search || '');
        var changed = src !== lastTickSrc || page !== lastTickPage;
        lastTickSrc = src;
        lastTickPage = page;
        var leaving = leaveToYouTube(video, player);
        if (leaving ? lock.locked : (changed || !lock.locked || lock.player !== player)) {
            applyQuality(player, video, '');
        }
    }

    // ---------------------------------------------------------------
    // Kalite secimi (1.26)
    // ---------------------------------------------------------------
    //
    // 2026-10-02'de gercek m.youtube.com'da olculdu (375x211 satir ici
    // oynatici, Big Buck Bunny):
    //   * YouTube'un otomatik kalitesi oynaticinin CSS boyutuna bakiyor ve
    //     kucuk oynaticiya 360p seciyor. Cihazda da 640x360 olculmustu.
    //   * setPlaybackQualityRange(alt, ust) alt ve ust FARKLIYSA alt siniri
    //     YOK SAYIYOR: 'hd720'-'hd1080' verilince 480p secti. 1.25 tam olarak
    //     bunu yapiyordu; kullanici "480 ile basliyor" dedi.
    //   * Oynatici o ana kadar ~50 sn'lik 360p TAMPON doldurmustu; yeni kalite
    //     ancak o tampon bitince gorunecekti ("640 ile basliyor").
    //   * Alt ve ust ESITKEN ('hd720'-'hd720') oynatici tamponu bosaltip ~1 sn
    //     icinde 1280x720'ye geciyor. Ayni kaliteye tekrar kilitlemek bir sey
    //     yapmiyor (tampon korunuyor). 720p -> 1080p gecisi ~0.6 sn bosluk.
    //   * Video yuklenmeye baslarken (loadstart) kilitlenince bosaltacak tampon
    //     yok: ilk kare dogrudan istenen kalitede.
    //   * O anda adres cubugu henuz ESKI videoyu gosterebiliyor. 1.25 kimligi
    //     adresten okuyordu; kimlik artik oynaticidan (getVideoData).
    //   * setPlaybackQuality (tek arguman) artik hicbir sey yapmiyor.
    //
    // Neden yon degisince kalite DEGISMIYOR (1.27): 1.26 dikeyde 720p, yatayda
    // 1080p kilitliyordu ve kullanici "cevirince video kisa sure duruyor"
    // dedi - o ~0.6 sn'lik bosluk. Oynaticinin kodunda bakildi (base.js,
    // 2026-10-02): genel API her istegi "elle secim" (sebep "m", kilitli)
    // olarak kuruyor ve kilitli "m" istegi anlik gecis yolundan gidip tamponu
    // bosaltiyor. Kilitsiz istekler normal uyarlamali yoldan gidiyor ama orada
    // YouTube bazi durumlarda listeyi 480p'ye kadar kisiyor (1.25'in 480p'si).
    // Disaridan kesintisiz kalite degistirmenin yolu yok; kalite video basina
    // BIR KEZ, yuklenirken kilitleniyor.
    //
    // Kural:
    //   * Izleme sayfasi: ayardaki sinir (1080p; sinirsizda en yuksek), dikey
    //     ya da yatay fark etmez. Daha az veri isteyen siniri 720p yapar.
    //   * Shorts (1.30): kilit YOK, kalite YouTube'un; onceden yukleme
    //     calissin (bkz. leaveToYouTube). Istisna (1.35): ayar acik ve telefon
    //     Wi-Fi'deyse uygulama NS.shortsLock veriyor; Shorts da izleme sayfasi
    //     gibi kilitleniyor.
    //   * Tavan 360/480 ise eski davranis: yalnizca tavanin ustunde secenek
    //     varsa tavana kilit (kullanici bilerek dusuk kalite istemis).
    //   * Akistaki onizlemelere dokunulmuyor. YouTube kilidi kalici tercih
    //     olarak da sakliyor; onceden kilit konduysa onizlemede birakiliyor
    //     ('auto'), yoksa onizlemeler de 720p yuklerdi.
    //   * Kilit uyarlamali kaliteyi kapatiyor: yavas baglantida video tekrar
    //     tekrar tampon bekliyorsa kalite bir basamak dusuruluyor (en fazla iki).
    //   * Telefon isinirsa uygulama NS.thermalLimit veriyor; en fazla o.

    var QUALITY_CAP = {360: 'medium', 480: 'large', 720: 'hd720', 1080: 'hd1080'}[MAX_SHORT_SIDE] || '';
    NS.qualityCap = MAX_SHORT_SIDE;   // tani icin: betigin gercekte kullandigi tavan

    // YouTube her setPlaybackQualityRange cagrisini "kullanicinin sectigi
    // kalite" olarak 360 gun sakliyor (base.js: 'yt-player-quality',
    // 31104000 sn; oynaticinin ilk kalitesini belirledigi olculdu). Uygulama
    // yeniden acildiginda kilit nesnesi bos oldugu icin onizlemede birakma
    // hic calismiyor, ana sayfa onizlemeleri de bu kayitla (1080p)
    // baslayabiliyordu. Izleme sayfasinda kilit her videonun yuklenme aninda
    // zaten yeniden konuyor; kaydi silmek zararsiz. Betik belge basinda,
    // oynatici kaydi okumadan once calisiyor.
    try {
        window.localStorage.removeItem('yt-player-quality');
    } catch (e) { /* gizli mod, kota ya da localStorage yok: yoksay */ }
    // Yuksekten dusuge. 'auto' bir seviye degil.
    var QUALITY_ORDER = ['highres', 'hd2880', 'hd2160', 'hd1440', 'hd1080',
                         'hd720', 'large', 'medium', 'small', 'tiny'];
    var MAX_DOWNGRADE = 2;

    NS.qualityLocks = 0;        // kilit sayisi
    NS.qualityLast = '';        // son karar, tani icin
    NS.qualityDowngrades = 0;   // takilma yuzunden dusurulen

    function rank(level) {
        var i = QUALITY_ORDER.indexOf(level);
        return i < 0 ? QUALITY_ORDER.length : i;
    }

    function isLevel(level) {
        return rank(level) < QUALITY_ORDER.length;
    }

    /** Listede `max`'i asmayan en yuksek seviye; `max` bossa en yuksegi. */
    function bestUpTo(levels, max) {
        var best = '';
        for (var i = 0; i < levels.length; i++) {
            var level = levels[i];
            if (!isLevel(level)) continue;
            if (max && rank(level) < rank(max)) continue;
            if (!best || rank(level) < rank(best)) best = level;
        }
        return best;
    }

    /** `level`in `steps` basamak altindaki, listede bulunan seviye. */
    function stepDown(levels, level, steps) {
        var out = level;
        for (var s = 0; s < steps; s++) {
            var below = QUALITY_ORDER[rank(out) + 1];
            var next = below ? bestUpTo(levels, below) : '';
            if (!next) break;
            out = next;
        }
        return out;
    }

    function onWatchLikePage() {
        var path = location.pathname || '';
        return path.indexOf('/watch') === 0 || path.indexOf('/live/') === 0;
    }

    function onShortsPage() {
        return (location.pathname || '').indexOf('/shorts/') === 0;
    }

    /**
     * Kalite YouTube'a mi birakiliyor (kilit yok, varsa birakiliyor)?
     *
     *   * Shorts (1.30): kullanici "Shorts kaydirirken takiliyor" dedi.
     *     Gercek sayfada olculdu (2026-10-06): kilitsizken YouTube siradaki
     *     Short'u onceden yukluyor ve gecis 52 ms (360x640). Kilit (1080p)
     *     ilk Short'ta yuklemeyi iptal edip bastan yukletiyor (abort ->
     *     emptied -> loadstart) ve her Short 1080x1920 iniyor: telefonda,
     *     mobil veride siradaki Short zamaninda onceden yuklenemiyor. Shorts'ta
     *     kilit 1.26'yla gelmisti; oncesinde kaydirma sorunsuzdu.
     *   * Akistaki onizleme: izleme sayfasi DISINDA ve SESSIZ oynuyor.
     *     Kullanicinin actigi video sesli; akistan videoya gecerken oynatici
     *     adres degismeden yuklemeye baslayabiliyor, o an da sesli oldugu icin
     *     taniniyor.
     *
     *     Sessiz ama onizleme degil (1.32): kullanici sesi kapatmissa akistan
     *     acilan video da sessiz; adres henuz degismemisken onizleme saniliyor,
     *     kilit gec konup basta ~0.6 sn takiliyordu. Oynatici satir ici olup
     *     olmadigini kendisi soyluyor (isInline, base.js); acikca "satir ici
     *     degil" diyorsa kullanicinin videosu. Soylemiyorsa eski kural.
     */
    // Wi-Fi'de Shorts (1.35): 1.30'un takilmasi mobil veride olculmustu
    // (kilitli her Short ~3 kat veri, siradaki zamaninda inmiyor). Wi-Fi'de bu
    // bedel yok; ayar aciksa uygulama NS.shortsLock = true veriyor (Wi-Fi'ye
    // gecince ve her yeni belgede, BrowserModel.pushShortsQuality). Mobil
    // veriye donulunce false: siradaki Short'ta kilit birakiliyor. Bayrak belge
    // yuklenip bitince geldigi icin ilk Short kilitsiz basliyor.
    if (typeof NS.shortsLock !== 'boolean') NS.shortsLock = false;

    function leaveToYouTube(video, player) {
        if (onShortsPage()) return NS.shortsLock !== true;
        if (onWatchLikePage()) return false;
        if (!video) return true;
        if (!video.muted) return false;
        var inline = null;
        try {
            if (player && typeof player.isInline === 'function') inline = player.isInline();
        } catch (e) { /* yoksay */ }
        return inline !== false;
    }

    var downgrades = Object.create(null);   // video kimligi -> basamak
    var downgradeOrder = [];

    // --- Bant genisligi (1.31) -----------------------------------------------
    //
    // Kilit YouTube'un uyarlamali kalitesini kapatiyor: 1.27-1.30 baglanti
    // zayifken de 1080p kilitliyordu; video once birkac kez tampon bekliyor,
    // ancak sonra takilma kurali kaliteyi dusuruyordu ("ara ara takiliyor").
    // Artik kilit baglantinin TASIYABILECEGI en iyi seviyeye konuyor: iyi
    // baglantida yine tavan (1080p), zayifta durmadan oynayan seviye.
    //
    // Olcu YouTube'un kendisinin: oynatici her indirmede bant genisligini
    // olcup localStorage 'yt-player-bandwidth'e yaziyor ({"data":
    // "{\"byterate\":<bayt/sn>,...}"}; m.youtube.com'da goruldu). Gereken bit
    // hizi oynatici cevabindan (averageBitrate; 1080p60 H.264 ~3.2 Mbps,
    // 720p ~1.1 Mbps). Pay: olcum, ortalama bit hizinin 1.5 katini karsilamali.
    // Olcum ya da bit hizi yoksa (ilk acilis) tavan.
    var BANDWIDTH_HEADROOM = 1.5;

    NS.bandwidthMbps = 0;      // tani: son okunan olcum
    NS.bandwidthLimited = 0;   // tani: baglantiya gore tavanin altinda secilen

    function bandwidthBps() {
        try {
            var raw = window.localStorage.getItem('yt-player-bandwidth');
            if (!raw) return 0;
            var outer = nativeParse.call(JSON, raw);
            if (!outer || typeof outer.data !== 'string') return 0;
            var byterate = Number(nativeParse.call(JSON, outer.data).byterate);
            return byterate > 0 && isFinite(byterate) ? byterate * 8 : 0;
        } catch (e) {
            return 0;
        }
    }

    /** `level`dan asagi dogru, baglantiya sigan ilk seviye. */
    function fitBandwidth(levels, level, id) {
        var rates = bitrates[id];
        var bps = bandwidthBps();
        NS.bandwidthMbps = bps ? Math.round(bps / 1e5) / 10 : 0;
        if (!rates || !bps) return level;
        var candidate = level;
        for (var guard = 0; guard < QUALITY_ORDER.length; guard++) {
            var rate = rates[candidate];
            if (!rate || rate * BANDWIDTH_HEADROOM <= bps) break;
            var below = QUALITY_ORDER[rank(candidate) + 1];
            var next = below ? bestUpTo(levels, below) : '';
            if (!next) break;     // en dusuk seviye: yine de bu
            candidate = next;
        }
        if (candidate !== level) NS.bandwidthLimited++;
        return candidate;
    }

    /** Bu video icin kilit seviyesi; kilit konmayacaksa ''. Yon bakilmiyor. */
    function targetQuality(levels, id) {
        var level;
        if (MAX_SHORT_SIDE === 360 || MAX_SHORT_SIDE === 480) {
            var above = false;
            for (var i = 0; i < levels.length; i++) {
                if (isLevel(levels[i]) && rank(levels[i]) < rank(QUALITY_CAP)) above = true;
            }
            if (!above) return '';
        }
        // Tavan ('' = sinirsiz: en yuksek), sonra baglanti.
        level = bestUpTo(levels, QUALITY_CAP);
        if (!level) return '';
        level = fitBandwidth(levels, level, id);

        var thermal = String(NS.thermalLimit || '');
        if (isLevel(thermal) && rank(thermal) > rank(level)) {
            level = bestUpTo(levels, thermal) || level;
        }
        var down = downgrades[id] || 0;
        if (down) level = stepDown(levels, level, down);
        return level;
    }

    function playerOf(video) {
        var p = video && video.closest ? video.closest('.html5-video-player') : null;
        return p || document.getElementById('movie_player') ||
            document.querySelector('.html5-video-player');
    }

    function videoOf(player) {
        return player && player.querySelector ? player.querySelector('video') : null;
    }

    function videoIdOf(player) {
        try {
            var data = typeof player.getVideoData === 'function' ? player.getVideoData() : null;
            if (data && typeof data.video_id === 'string' && data.video_id) return data.video_id;
        } catch (e) { /* yoksay */ }
        return currentVideoId();
    }

    // errors: bu videoda, kilit konduktan sonraki cozme hatalari (1.47).
    var lock = { player: null, id: '', level: '', locked: false, errors: 0 };

    // --- YouTube'un kendi yeniden yuklemesi (1.39) -----------------------------
    //
    // Telefonda olculdu (2026-12-14, iPhone 13, iOS 27.3, oynatici b6fad11a):
    // cevirdikten sonra (bazen hemen, bazen ~8 sn sonra) oynatici medyayi
    // kendisi bastan yukluyor (load(), yeni blob, emptied -> loadstart) ve
    // cogu zaman daha dusuk kalitede donuyor (1080p -> 480p -> 360p).
    // Kullanicinin gordugu "donen yuvarlak" bu; bizim kodumuz videoyu yeniden
    // yuklemiyor. Kilit nesnesi ayni video ve seviyeyi gosterdigi icin kilit
    // geri konmuyordu ve video izlemenin sonuna kadar 360p kaliyordu.
    // Yeniden yuklemenin loadedmetadata aninda kalite kilidin altindaysa kilit
    // geri konuyor, ama HEMEN degil: 1.39 tam o anda kilitliyordu ve telefonda
    // oynatici "yukleniyor" durumunda takili kaldi (oynatici durum 3, video
    // duraklatilmis, 20 sn hazir tampon; ayni takilma yeniden yukleme
    // sirasinda elle kilitlenince de olculdu). YouTube o anda kaldigi saniyeye
    // sariyor; ikinci bir yeniden yukleme onunla cakisiyor. Artik video
    // yeniden OYNAMAYA basladiktan RELOCK_DELAY sonra, saniyelik turda
    // (oynatma surerken kilit ~0.6 sn'lik normal gecis). YouTube israr ederse
    // (or. kendi isi ya da performans siniri) dongu olmasin: video basina en
    // fazla 3 kez.
    var MAX_RELOCK = 3;
    var RELOCK_DELAY = 3000;
    var pendingRelock = null;            // { player, id, since }
    var relocks = Object.create(null);   // video kimligi -> sayi
    var relockOrder = [];
    NS.qualityRelocks = 0;               // tani

    function droppedBelow(player, target) {
        var current = '';
        try {
            current = typeof player.getPlaybackQuality === 'function' ? player.getPlaybackQuality() : '';
        } catch (e) { return false; }
        return isLevel(current) && rank(current) > rank(target);
    }

    function markRelock(video) {
        var player = playerOf(video);
        // Kalite bu anda henuz eski gorunebilir; dusus oynama basladiktan
        // sonra applyQuality icinde kontrol ediliyor.
        if (!lock.locked || lock.player !== player || !lock.level) return;
        pendingRelock = { player: player, id: lock.id, since: 0 };
    }

    /** Saniyelik tur: bekleyen yeniden kilit, video oturduktan sonra. */
    function relockTick(player) {
        var p = pendingRelock;
        if (!p) return;
        if (p.player !== player || !lock.locked || lock.player !== player || lock.id !== p.id) {
            pendingRelock = null;
            return;
        }
        var video = videoOf(player);
        var state = -1;
        try { state = typeof player.getPlayerState === 'function' ? player.getPlayerState() : -1; } catch (e) { /* yoksay */ }
        var playing = state === 1 && video && !video.paused && !video.seeking;
        if (!playing || adShowing()) { p.since = 0; return; }
        var now = Date.now();
        if (!p.since) { p.since = now; return; }
        if (now - p.since < RELOCK_DELAY) return;
        pendingRelock = null;
        applyQuality(player, video, 'yeniden kilit');
    }

    // --- Medya hatasindan sonra giden ses (1.47) --------------------------------
    //
    // Kullanici: "ikinci kez cevirince ekran kararip geri geliyor ama ses yok".
    // Telefonda yataya cevirince iOS bazen cozme hatasi veriyor
    // (MEDIA_ERR_DECODE, kod 3). YouTube ilk hatada medyayi yeniden yukluyor;
    // ikincisinde bir alt kaliteye iniyor. Kilit alt = ust oldugu icin inecek
    // kalite bulamiyor ve videoyu bastan aciyor: SESSIZ. Bilgisayarda sahte
    // hatayla olculdu (2027-01-01): kilitle her seferinde, kilitsiz hic.
    //
    // Hata aninda kilidi gevsetmek denendi, KULLANILMADI: bastan acma olmuyor
    // ama video sonuna kadar 480p ve altinda kaliyor; kilidi geri koymak (bir
    // basamak asagi bile) bastan acmayi geri getiriyor.
    //
    // Ses geri aciliyor: hatadan once sesli olan AYNI video, hatadan sonraki
    // ilk 'playing'de. Kullanicinin kapattigi ses acilmiyor.
    //
    // Siyah ekran: YouTube ikinci hatadan itibaren o kaliteyi eliyor. Elenen
    // kaliteye yeniden kilitlemek videoyu bastan actiriyor; bu ikinci kez
    // olunca oynatici olu kaliyor (durum -1, 0p, siyah; dorduncu hatadan sonra
    // olculdu). MAX_ERRORS hatadan sonra o videoda kilide dokunulmuyor: kalite
    // dusebiliyor ama video oynuyor. Baska videoda kilit yine normal.
    var MAX_ERRORS = 2;
    var SOUND_WINDOW = 20000;
    var audible = null;      // { player, id, at }
    NS.mediaErrors = 0;      // tani
    NS.soundRestored = 0;    // tani

    function onMediaError(video) {
        var player = playerOf(video);
        if (!player || !video.error) return;
        NS.mediaErrors++;
        if (video.error.code === 3 && lock.locked && lock.player === player) lock.errors++;
        audible = null;
        if (!adShowing() && !video.muted &&
            typeof player.isMuted === 'function' && !player.isMuted()) {
            audible = { player: player, id: videoIdOf(player), at: Date.now() };
        }
    }

    function restoreAfterError(video) {
        var a = audible;
        if (!a || adShowing()) return;
        audible = null;
        if (playerOf(video) !== a.player || videoIdOf(a.player) !== a.id ||
            Date.now() - a.at > SOUND_WINDOW) return;
        if (a.player.isMuted() && typeof a.player.unMute === 'function') {
            a.player.unMute();
            NS.soundRestored++;
        }
    }

    // --- Takili kalan oynatici (1.40) -------------------------------------------
    //
    // Telefonda iki kez olculdu: oynatici "yukleniyor" (durum 3) gosteriyor,
    // video yerinde sayiyor, ama elinde saniyelerce hazir tampon var
    // (readyState 4, 19-20 sn). Kendiliginden cikmiyor; playVideo() de
    // cikarmadi, kaldigi yere kucuk bir sarma + playVideo() cikardi. Bu durum
    // 4 sn surerse ayni sey yapiliyor (en fazla 15 sn'de bir).
    //
    // 1.41: takilma en cok uygulamaya donunce oluyor (telefonda: ~13 sn askida
    // kaldiktan sonra; 5 sn'de cozuldu). Donuste sure o andan sayiliyor ve
    // 1,5 sn yetiyor; ilk ilerleyen karede olagan 4 sn'ye donuluyor.
    var STUCK_MS = 4000;
    var STUCK_RETURN_MS = 1500;
    var STUCK_COOLDOWN = 15000;
    var stuck = { t: -1, since: 0, last: 0, returned: false };
    NS.stuckNudges = 0;   // tani

    // 1.46: takilmalar cevirince de goruluyor (oynatici medyayi kendisi
    // yeniden yukluyor). Cevirmeden sonraki 20 sn'de de 1,5 sn yetiyor.
    var TURN_WINDOW = 20000;
    var turnedAt = 0;
    if (typeof window.addEventListener === 'function') {
        window.addEventListener('orientationchange', function () { turnedAt = Date.now(); }, true);
    }

    function bufferedAhead(video) {
        try {
            var b = video.buffered, t = video.currentTime;
            for (var i = 0; b && i < b.length; i++) {
                if (b.start(i) <= t + 0.1 && b.end(i) > t) return b.end(i) - t;
            }
        } catch (e) { /* yoksay */ }
        return 0;
    }

    function stuckTick(player) {
        var video = videoOf(player);
        if (!video || typeof player.getPlayerState !== 'function' || document.hidden ||
            NS.pauseHeld) {   // music.js: kullanicinin duraklatmasi korunuyor
            stuck.since = 0;
            return;
        }
        var state = -1;
        try { state = player.getPlayerState(); } catch (e) { /* yoksay */ }
        var t = Number(video.currentTime);
        var frozen = state === 3 && video.readyState >= 3 && !video.seeking &&
            bufferedAhead(video) >= 3 && t === stuck.t && !adShowing();
        stuck.t = t;
        if (!frozen) { stuck.since = 0; stuck.returned = false; return; }
        var now = Date.now();
        if (!stuck.since) { stuck.since = now; return; }
        var quick = stuck.returned || (turnedAt && now - turnedAt < TURN_WINDOW);
        if (now - stuck.since < (quick ? STUCK_RETURN_MS : STUCK_MS) ||
            now - stuck.last < STUCK_COOLDOWN) return;
        stuck.since = 0;
        stuck.returned = false;
        stuck.last = now;
        // Ag beklemesi degil: takilma sayaci kaliteyi dusurmesin.
        stall.since = 0;
        stall.ignoreUntil = now + 5000;
        try {
            if (typeof player.seekTo === 'function') player.seekTo(t + 0.1, true);
            if (typeof player.playVideo === 'function') player.playVideo();
            NS.stuckNudges++;
        } catch (e) { /* yoksay */ }
    }

    /** Uygulamaya donuldu: takilma suresi bu andan sayilsin. */
    function noteReturn() {
        var video = observedPlayer && videoOf(observedPlayer);
        if (document.hidden || !video) return;
        stuck.t = Number(video.currentTime);
        stuck.since = Date.now();
        stuck.returned = true;
    }

    function applyQuality(player, video, reason) {
        if (!player || typeof player.setPlaybackQualityRange !== 'function') return;
        video = video || videoOf(player);

        if (leaveToYouTube(video, player)) {
            // Kilit oynaticida kaliyor (izleme sayfasindan gelindiyse); kilitsiz
            // istek tamponu bosaltmiyor, yani birakmak kesinti yapmiyor.
            if (lock.locked && lock.player === player) {
                lock = { player: null, id: '', level: '', locked: false, errors: 0 };
                try { player.setPlaybackQualityRange('auto', 'auto'); } catch (e) { /* yoksay */ }
                NS.qualityLast = 'birakildi (' + (onShortsPage() ? 'shorts' : 'onizleme') + ')';
            }
            return;
        }
        if (adShowing()) return;   // reklam videosuna kilit konmasin

        var id = videoIdOf(player);
        if (!id) return;
        var levels = null;
        try { levels = player.getAvailableQualityLevels(); } catch (e) { /* yoksay */ }
        if (!levels || !levels.length) return;

        var target = targetQuality(levels, id);
        if (!target) return;
        var same = lock.locked && lock.player === player && lock.id === id;
        if (same && lock.errors >= MAX_ERRORS) return;
        if (same && lock.level === target) {
            if (reason !== 'yeniden kilit' || !droppedBelow(player, target) ||
                (relocks[id] || 0) >= MAX_RELOCK) return;
            remember(relocks, relockOrder, id, (relocks[id] || 0) + 1);
            NS.qualityRelocks++;
        }

        try {
            player.setPlaybackQualityRange(target, target);
        } catch (e) {
            return;
        }
        lock = { player: player, id: id, level: target, locked: true, errors: same ? lock.errors : 0 };
        // Kilit tamponu bosaltabiliyor; ardindan gelen bekleme takilma sayilmasin.
        stall.ignoreUntil = Date.now() + 5000;
        NS.qualityLocks++;
        NS.qualityLast = target + (reason ? ' (' + reason + ')' : '');
    }

    function safeApply(reason, video) {
        try {
            applyQuality(video ? playerOf(video) : playerOf(null), video || null, reason);
        } catch (e) {
            NS.adblockError = 'kalite: ' + ((e && (e.name + ': ' + e.message)) || String(e));
        }
    }

    // Uygulama (isi durumu) ve testler icin.
    NS.applyQuality = function (reason) { safeApply(String(reason || 'uygulama')); };

    // --- Takilma: yavas baglantida kaliteyi dusur ---------------------------
    //
    // Kilitli kalite uyarlamali secimi kapatiyor. Oynatma basladiktan sonra
    // 60 sn icinde 3 bekleme ya da tek seferde 5 sn'den uzun bekleme olursa
    // o videoda bir basamak asagi. Video baslarken, kilitten hemen sonra ve
    // kullanici ileri/geri sardiginda gelen beklemeler sayilmiyor.

    var STALL_WINDOW = 60000;
    var STALL_COUNT = 3;
    var STALL_LONG = 5000;

    var stall = { since: 0, times: [], ignoreUntil: 0, video: null };

    NS.stalls = 0;      // oynatma sirasindaki tampon beklemeleri
    NS.stallMs = 0;     // toplam bekleme

    function isPlayerVideo(video) {
        return !!(video && video.tagName === 'VIDEO' && video.closest &&
            video.closest('.html5-video-player'));
    }

    function downgradeFor(video, why) {
        var player = playerOf(video);
        if (!lock.locked || lock.player !== player) return;
        var id = lock.id;
        if ((downgrades[id] || 0) >= MAX_DOWNGRADE) return;
        remember(downgrades, downgradeOrder, id, (downgrades[id] || 0) + 1);
        stall.times = [];
        NS.qualityDowngrades++;
        applyQuality(player, video, why);
    }

    function stallEnded(video) {
        if (!stall.since) return;
        var ms = Date.now() - stall.since;
        stall.since = 0;
        NS.stalls++;
        NS.stallMs += ms;
        var now = Date.now();
        stall.times.push(now);
        while (stall.times.length && now - stall.times[0] > STALL_WINDOW) stall.times.shift();
        if (ms > STALL_LONG || stall.times.length >= STALL_COUNT) downgradeFor(video, 'takilma');
    }

    /** Bekleme hic bitmiyorsa (playing gelmiyor) saniyelik turda yakalanir. */
    function checkLongStall() {
        if (!stall.since) return;
        var video = stall.video;
        // Bekleme sirasinda kullanici durdurduysa takilma degil.
        if (video && video.paused) {
            stall.since = 0;
            return;
        }
        if (Date.now() - stall.since <= STALL_LONG * 2) return;
        stall.since = 0;
        NS.stalls++;
        NS.stallMs += STALL_LONG * 2;
        if (video) downgradeFor(video, 'uzun bekleme');
    }

    function onMediaEvent(event) {
        try {
            var video = event && event.target;
            if (!isPlayerVideo(video)) return;
            var now = Date.now();
            switch (event.type) {
            case 'loadstart':
                stall.since = 0;
                stall.times = [];
                stall.ignoreUntil = now + 5000;
                safeApply('yukleme', video);
                break;
            case 'loadedmetadata':
                safeApply('', video);
                // Ayni videoda YouTube'un kendi yeniden yuklemesi de buraya
                // dusuyor; kalite kilidin altina indiyse kilit, video yeniden
                // oynamaya basladiktan sonra saniyelik turda geri konuyor.
                markRelock(video);
                break;
            case 'seeking':
                stall.ignoreUntil = now + 2000;
                break;
            case 'waiting':
                if (now >= stall.ignoreUntil && !video.seeking && !video.paused) {
                    stall.since = now;
                    stall.video = video;
                }
                break;
            case 'playing':
                stallEnded(video);
                safeApply('', video);
                restoreAfterError(video);
                break;
            case 'error':
                onMediaError(video);
                break;
            }
        } catch (e) {
            NS.adblockError = 'medya olayi: ' + ((e && (e.name + ': ' + e.message)) || String(e));
        }
    }

    // Medya olaylari kabarcik yapmiyor: yakalama asamasinda dinleniyor.
    // Yon ve tam ekran degisimi BILINCLI olarak dinlenmiyor: kalite yonle
    // degismiyor (yukaridaki "Neden yon degisince..." aciklamasi).
    ['loadstart', 'loadedmetadata', 'seeking', 'waiting', 'playing', 'error'].forEach(function (type) {
        document.addEventListener(type, onMediaEvent, true);
    });

    // --- Sayfa donmasi olcumu -------------------------------------------------
    //
    // Saniyelik tur gecikirse sayfanin ana is parcacigi o sure boyunca mesgul
    // demek: kullanicinin "donuyor" dedigi sey. Sayfa gizliyken (arka plan,
    // kilit ekrani) zamanlayicilar zaten bekletiliyor; o araliklar sayilmiyor.

    var FREEZE_GAP = 2500;   // ms; beklenen 1000
    var lastTickAt = 0;

    NS.pageFreezes = 0;
    NS.pageFreezeMax = 0;

    function measureFreeze() {
        var now = Date.now();
        // background.js varken document.hidden hep false; gercegi NS.backgrounded.
        if (document.hidden || NS.backgrounded) {
            lastTickAt = 0;
            return;
        }
        if (lastTickAt) {
            var gap = now - lastTickAt;
            if (gap > FREEZE_GAP) {
                NS.pageFreezes++;
                if (gap > NS.pageFreezeMax) NS.pageFreezeMax = gap;
            }
        }
        lastTickAt = now;
    }

    // background.js olayi sayfaya ulastirmiyor; donuste bunu kendisi cagiriyor.
    NS.pageReturned = function () {
        lastTickAt = 0;
        noteReturn();
    };
    document.addEventListener('visibilitychange', NS.pageReturned, true);

    /**
     * pip.js'teki ders burada da uygulaniyor: setInterval bir istisnayi sessizce
     * yutuyor. Yakalayip tani ekranina tasiyoruz, yoksa "adblock yuklu: evet"
     * yazarken oynatici takibi ve diyalog temizligi coktan durmus olabilir.
     */
    function tick() {
        NS.adblockTicks++;
        try {
            measureFreeze();
            watch();
        } catch (e) {
            NS.adblockError = (e && (e.name + ': ' + e.message)) || String(e);
        }
    }

    setInterval(tick, 1000);

    // Kurulum bayragi EN SONDA: yukarida bir istisna olursa bayrak konmamis
    // kalir ve sonraki gezinmede kurulum bastan denenebilir. Basta konsaydi
    // yarim kurulmus bir durum kalici olurdu.
    NS.adblockInstalled = true;
})();

    })(YT, NS);

    // ---- YTNoAds/dates.js ----
    (function (YT, NS) {
/*
 * Video kartlarina yayin tarihi (1.33).
 *
 * Mobil site tarihi bazi listelerde SUNUCUDAN hic gondermiyor. 2026-10-26'da
 * gercek m.youtube.com'da olculdu (390x844, iPhone kimligi):
 *   * Arama ve kanal sayfasi: kartta "34 B goruntuleme • 12 saat once" var;
 *     videoWithContextRenderer.publishedTimeText dolu.
 *   * Izleme sayfasindaki onerilen videolar: kartta yalnizca "Kanal • 544 B
 *     goruntuleme". Ayni renderer'da publishedTimeText YOK, erisilebilirlik
 *     etiketinde de tarih yok. Gizlenmis degil, veri hic gelmiyor.
 *   * Izleme sayfasinin basligi altinda tarih var ama "@kanal 76 begenme
 *     34 B goruntuleme 12 saat on|" diye "daha fazla" dugmesinin altinda
 *     kesiliyor (satir kaydirmasi kapali, sagda soluklastirma maskesi).
 *
 * Eksik tarih video kimligiyle tek tek isteniyor: youtubei/v1/player, alan
 * maskesiyle (X-Goog-FieldMask) yalnizca microformat'taki yayin tarihi —
 * cevap ~100 bayt, tam cevap 5 KB+. Yalnizca ekrana yaklasan kartlar icin,
 * en fazla PARALLEL istek ayni anda, cerezsiz (credentials: 'omit'): istek
 * oturuma ve izleme gecmisine baglanmiyor. Sonuc yalnizca bellekte tutuluyor;
 * youtube.com'un depolamasina iz birakilmiyor.
 *
 * Cevap {microformat: ...} bicimde: adblock.js'in Response.json yamasi onu
 * Innertube cevabi saymiyor (looksLikeInnertube), dokunmadan geciriyor.
 */
(function () {
    'use strict';

    if (typeof YT !== 'object' || typeof NS !== 'object' || NS.datesInstalled) return;
    if (!/(^|\.)youtube\.com$/.test(location.hostname)) return;
    NS.datesInstalled = true;

    // Tani sayaclari.
    NS.datesAdded = 0;       // karta eklenen tarih
    NS.datesFetched = 0;     // basarili istek
    NS.datesFailed = 0;      // basarisiz istek (ag, HTTP, cevapta tarih yok)
    NS.datesLastError = '';
    NS.datesSeeded = 0;      // kalici onbellekten gelen kayit (1.35)

    var MARK = 'data-ytna-date';     // eklenen ogelerde; degeri video kimligi
    var PARALLEL = 3;
    var RETRY_AFTER = 120000;        // basarisiz kimlik bu sureden once tekrar istenmez (ms)
    var BACKOFF = 60000;             // HTTP 429'da kuyruk bu kadar bekler (ms)
    var CACHE_LIMIT = 500;
    var FIELD_MASK = 'microformat.playerMicroformatRenderer.publishDate';
    // ytcfg okunamazsa. Eski bir surum de kabul ediliyor; surumsuz istek
    // ise 400 "Precondition check failed" donuyor (olculdu).
    var FALLBACK_CLIENT_VERSION = '2.20261022.04.00';

    var nativeFetch = typeof window.fetch === 'function' ? window.fetch.bind(window) : null;

    // ---------------------------------------------------------------
    // Bicim
    // ---------------------------------------------------------------

    var UNITS = [
        ['year', 31536000], ['month', 2592000], ['week', 604800],
        ['day', 86400], ['hour', 3600], ['minute', 60], ['second', 1]
    ];

    var formatter = null;
    function relativeFormatter() {
        if (formatter) return formatter;
        var lang = (document.documentElement && document.documentElement.lang) || 'tr';
        try {
            formatter = new Intl.RelativeTimeFormat(lang, { numeric: 'always' });
        } catch (e) {
            formatter = new Intl.RelativeTimeFormat('tr', { numeric: 'always' });
        }
        return formatter;
    }

    /**
     * YouTube'un kendi bicimi: en buyuk tam birim, asagi yuvarlanmis
     * ("12 saat once", "3 hafta once", "4 yil once"). Ay 30, yil 365 gun.
     */
    function relative(ms, now) {
        var seconds = Math.max(0, (now - ms) / 1000);
        for (var i = 0; i < UNITS.length; i++) {
            if (seconds >= UNITS[i][1] || i === UNITS.length - 1) {
                return relativeFormatter().format(-Math.floor(seconds / UNITS[i][1]), UNITS[i][0]);
            }
        }
        return '';
    }

    /**
     * Karttaki kendi tarih metni: "12 saat once", "12 sa. once", "2 days ago",
     * ve biten canli yayinda "12 saat once yayinlandi" / "Streamed 3 hours
     * ago". Sonda olmasi sart degil: 1.33'te "yayinlandi" ile biten kart
     * tarihsiz sanilip yanina celisen ikinci bir tarih ekleniyordu (telefonda
     * Abonelikler'de goruldu, 2026-10-26).
     */
    var OWN_DATE = /(^|\s)(önce|ago)(\s|$)/i;
    /**
     * Tarih eklenmeyecek kartlar. Canli yayin: tarih yerine izleyici sayisi.
     * Planlanmis yayin / prömiyer: kartta "26.10.2026 12:15 tarihi icin
     * planlandi" yaziyor; publishDate olusturulma ani, "3 dakika once" diye
     * eklenince yaniltiyordu (ayni olcum).
     */
    var SKIP = /izliyor|izleyici|watching|bekliyor|waiting|planland|scheduled|premieres/i;

    function videoId(href) {
        var m = /[?&]v=([A-Za-z0-9_-]{11})/.exec(href || '');
        return m ? m[1] : '';
    }

    /** Cevaptaki yayin zamani (ms) ya da 0. */
    function publishTime(json) {
        var micro = json && json.microformat && json.microformat.playerMicroformatRenderer;
        var ms = micro && typeof micro.publishDate === 'string' ? Date.parse(micro.publishDate) : NaN;
        return ms > 0 ? ms : 0;
    }

    // ---------------------------------------------------------------
    // Onbellek ve istek kuyrugu
    // ---------------------------------------------------------------

    var times = Object.create(null);     // kimlik -> yayin zamani (ms)
    var timeOrder = [];
    var failedAt = Object.create(null);  // kimlik -> son basarisizlik
    var inFlight = Object.create(null);
    var queue = [];
    var running = 0;
    var pausedUntil = 0;

    function remember(id, ms) {
        if (!(id in times)) {
            timeOrder.push(id);
            if (timeOrder.length > CACHE_LIMIT) delete times[timeOrder.shift()];
        }
        times[id] = ms;
    }

    // Kalici onbellek (1.35). Onbellek sayfayla birlikte olup her acilista ve
    // her tam yuklemede ayni videolar yeniden isteniyordu. Saklama Swift'te,
    // uygulamanin kendi Caches klasorunde; youtube.com'un depolamasina iz
    // birakilmiyor. Swift yeni belgede NS.datesMerge ile eski kayitlari veriyor,
    // arka plana gecerken ve tam yuklemeden once NS.datesExport ile aliyor.
    // Iki yonde de kimlik ve zaman dogrulaniyor: bu nesne sayfa dunyasinda.
    var VIDEO_ID = /^[A-Za-z0-9_-]{11}$/;
    var MIN_TIME = Date.UTC(2005, 0, 1);

    function validEntry(entry) {
        return entry && typeof entry[0] === 'string' && VIDEO_ID.test(entry[0])
            && typeof entry[1] === 'number' && entry[1] >= MIN_TIME && entry[1] <= Date.now() + 864e5;
    }

    NS.datesMerge = function (list) {
        if (!list || typeof list.length !== 'number') return 0;
        var added = 0;
        for (var i = 0; i < list.length && i < CACHE_LIMIT * 2; i++) {
            if (!validEntry(list[i]) || list[i][0] in times) continue;
            remember(list[i][0], list[i][1]);
            added++;
        }
        NS.datesSeeded = (NS.datesSeeded || 0) + added;
        if (added) schedule();
        return added;
    };

    /** En yeniler sonda: Swift sinira gelince bastan kirpiyor. */
    NS.datesExport = function () {
        var out = [];
        for (var i = 0; i < timeOrder.length; i++) out.push([timeOrder[i], times[timeOrder[i]]]);
        return out;
    };

    function clientVersion() {
        try {
            var cfg = window.ytcfg;
            var v = cfg && typeof cfg.get === 'function' ? cfg.get('INNERTUBE_CLIENT_VERSION') : '';
            if (typeof v === 'string' && /^\d+\.\d+/.test(v)) return v;
        } catch (e) { /* yoksay */ }
        return FALLBACK_CLIENT_VERSION;
    }

    function want(id) {
        if (id in times || inFlight[id]) return;
        if (failedAt[id] && Date.now() - failedAt[id] < RETRY_AFTER) return;
        if (queue.indexOf(id) < 0) queue.push(id);
        pump();
    }

    function pump() {
        if (!nativeFetch) return;
        var now = Date.now();
        if (now < pausedUntil) {
            setTimeout(pump, pausedUntil - now);
            return;
        }
        while (running < PARALLEL && queue.length) request(queue.shift());
    }

    function fail(id, reason) {
        failedAt[id] = Date.now();
        NS.datesFailed++;
        NS.datesLastError = reason;
    }

    function request(id) {
        running++;
        inFlight[id] = true;
        var done = function () {
            running--;
            delete inFlight[id];
            pump();
        };
        var body = JSON.stringify({
            context: { client: { clientName: 'MWEB', clientVersion: clientVersion() } },
            videoId: id
        });
        nativeFetch('/youtubei/v1/player?prettyPrint=false', {
            method: 'POST',
            credentials: 'omit',
            headers: { 'Content-Type': 'application/json', 'X-Goog-FieldMask': FIELD_MASK },
            body: body
        }).then(function (res) {
            if (!res.ok) {
                if (res.status === 429) pausedUntil = Date.now() + BACKOFF;
                throw new Error('HTTP ' + res.status);
            }
            return res.json();
        }).then(function (json) {
            var ms = publishTime(json);
            if (!ms) throw new Error('cevapta tarih yok');
            remember(id, ms);
            delete failedAt[id];
            NS.datesFetched++;
            done();
            schedule();
        }).catch(function (e) {
            fail(id, String(e && e.message || e).slice(0, 80));
            done();
        });
    }

    // ---------------------------------------------------------------
    // Kartlar
    // ---------------------------------------------------------------
    //
    // Kart: ytm-media-item (arama, kanal, onerilenler, akis). Tarih,
    // .media-item-metadata icindeki SON ytm-badge-and-byline-renderer'in
    // (goruntuleme satiri) sonuna YouTube'un kendi ogeleriyle ekleniyor:
    // ayirici + ItemByline. Arama sayfasinda YouTube ayni yapiyi kuruyor.

    var CARD = 'ytm-media-item';

    function row(card) {
        var rows = card.querySelectorAll('.media-item-metadata ytm-badge-and-byline-renderer');
        return rows.length ? rows[rows.length - 1] : null;
    }

    function cardId(card) {
        var link = card.querySelector('a[href*="/watch?v="]');
        return link ? videoId(link.getAttribute('href')) : '';
    }

    function hasOwnDate(line) {
        var items = line.querySelectorAll('.ytmBadgeAndBylineRendererItemByline');
        for (var i = 0; i < items.length; i++) {
            if (items[i].hasAttribute(MARK)) continue;
            if (OWN_DATE.test((items[i].textContent || '').trim())) return true;
        }
        return false;
    }

    function removeMarks(line) {
        var marked = line.querySelectorAll('[' + MARK + ']');
        for (var i = 0; i < marked.length; i++) {
            if (marked[i].parentNode) marked[i].parentNode.removeChild(marked[i]);
        }
    }

    function span(className, id) {
        var el = document.createElement('span');
        el.className = className;
        el.setAttribute(MARK, id);
        return el;
    }

    function insert(line, id, text) {
        var sep = span('ytmBadgeAndBylineRendererSeparator', id);
        sep.textContent = '•';
        var item = span('ytmBadgeAndBylineRendererItemByline', id);
        var inner = document.createElement('span');
        inner.className = 'ytAttributedStringHost';
        inner.textContent = text;
        item.appendChild(inner);

        var items = line.querySelectorAll('.ytmBadgeAndBylineRendererItemByline');
        var anchor = items.length ? items[items.length - 1] : null;
        var next = anchor ? anchor.nextSibling : null;
        line.insertBefore(sep, next);
        line.insertBefore(item, next);
        NS.datesAdded++;
    }

    /**
     * Ekrana yaklasinca istenir: once gorunenler, kaydirdikca digerleri.
     * Gozlemci yalnizca kesisim DEGISINCE haber veriyor; kart baska videoya
     * verilince gozlem yenileniyor ki ilk bildirim yeniden gelsin.
     */
    var observed = typeof WeakMap === 'function' ? new WeakMap() : null;
    var visibility = typeof IntersectionObserver === 'function'
        ? new IntersectionObserver(function (entries) {
            for (var i = 0; i < entries.length; i++) {
                if (!entries[i].isIntersecting) continue;
                var id = cardId(entries[i].target);
                if (id) want(id);
            }
        }, { rootMargin: '600px 0px' })
        : null;

    /**
     * Bir kart icin: tarihi varsa dokunma; geri donusturulmus kartta (YouTube
     * ayni ogeyi baska videoya veriyor) eski eklemeyi sil; tarih bilindiyse
     * ekle, bilinmiyorsa iste.
     */
    function process(card, now) {
        var id = cardId(card);
        var line = row(card);
        if (!line) return;
        var mine = line.querySelector('[' + MARK + ']');
        if (mine) {
            if (mine.getAttribute(MARK) === id) return;
            removeMarks(line);
        }
        if (!id || hasOwnDate(line) || SKIP.test(line.textContent || '')) return;
        if (id in times) {
            if (times[id] <= now) insert(line, id, relative(times[id], now));
            return;
        }
        if (visibility && observed) {
            if (observed.get(card) !== id) {
                if (observed.has(card)) visibility.unobserve(card);
                observed.set(card, id);
                visibility.observe(card);
            }
        } else {
            want(id);
        }
    }

    function scan() {
        var cards = document.querySelectorAll(CARD);
        var now = Date.now();
        for (var i = 0; i < cards.length; i++) {
            try { process(cards[i], now); } catch (e) { NS.datesLastError = String(e && e.message || e).slice(0, 80); }
        }
    }

    var scheduled = false;
    function schedule() {
        if (scheduled) return;
        scheduled = true;
        setTimeout(function () {
            scheduled = false;
            scan();
        }, 250);
    }

    // Kart eklendiginde ya da yeniden cizildiginde. Oynatici ici degisiklikler
    // (altyazi, kontroller) sayilmiyor: saniyede birkac kez geliyorlar.
    // `document` gozleniyor, documentElement degil: belge basinda o henuz
    // olmayabiliyor (Chromium'da olculdu, observe istisna atti).
    if (typeof MutationObserver === 'function') {
        new MutationObserver(function (records) {
            for (var i = 0; i < records.length; i++) {
                var target = records[i].target;
                if (target && target.closest && target.closest('#movie_player')) continue;
                schedule();
                return;
            }
        }).observe(document, { childList: true, subtree: true });
    }
    document.addEventListener('DOMContentLoaded', schedule);

    // ---------------------------------------------------------------
    // Izleme sayfasi basligi
    // ---------------------------------------------------------------
    //
    // Alt satir tek satira zorlanip sagdan soluklastiriliyor; kanal, begeni ve
    // goruntulemeden sonra tarih "daha fazla"nin altinda kaliyor. Satir
    // kaydirmaya acilinca tarih ikinci satira iniyor. Ayni oturumsuz sayfada
    // iki surum goruldu (YouTube denemesi), ikisi de ayni bicimde kesiyor:
    //   * span.slim-video-information-subtitle (flex, nowrap, maske)
    //   * span.ytVideoSubtitleViewModelSubtitleContent (ustune overflow:hidden)

    var STYLE_ID = 'yt-noads-dates-css';
    var CSS = '.slim-video-information-subtitle,.ytVideoSubtitleViewModelSubtitleContent{' +
        'flex-wrap:wrap!important;overflow:visible!important;' +
        '-webkit-mask-image:none!important;mask-image:none!important;}';

    function injectCss() {
        if (document.getElementById(STYLE_ID)) return;
        var head = document.head || document.documentElement;
        if (!head) return;
        var style = document.createElement('style');
        style.id = STYLE_ID;
        style.textContent = CSS;
        head.appendChild(style);
    }

    injectCss();
    document.addEventListener('DOMContentLoaded', injectCss);

    // Testler icin.
    NS.dates = { relative: relative, videoId: videoId, publishTime: publishTime, scan: scan };
})();

    })(YT, NS);

    // ---- YTNoAds/pip.js ----
    (function (YT, NS) {
/*
 * Resim-icinde-resim (PiP) dugmesi.
 *
 * Neden gerekli: WKWebView arka plana dusunce videoyu duraklatiyor. PiP acikken
 * oynatma devam ediyor, ekrani kilitleseniz bile ses kesilmiyor.
 *
 * Neden bir DUGME: iOS, PiP'e gecisi kasitli olarak kullanici hareketine
 * bagliyor. Apple'in kendi aciklamasi (Developer Forums, DTS):
 *
 *   "visibilitychange is not considered user interaction. Only begin PiP
 *    playback in response to user interaction and never programmatically.
 *    For example, webkitSetPresentationMode will trigger PiP if it is set as
 *    the action of a button."
 *
 * Yani uygulama arka plana dusunce PiP'i kendiliginden acmanin yolu yok;
 * denenirse olay tetikleniyor ama pencere hic gorunmuyor.
 *
 * Alternatif (dugme kullanmadan): videoyu tam ekran yapip sonra uygulamadan
 * cikmak. iOS tam ekrandan arka plana geciste PiP'i kendisi baslatiyor.
 *
 * Dugmenin cizimi, konumu ve gorunurlugu ui.js'te; oradaki aciklamalar bu
 * dosyada ogrenilen derslerin kaydi.
 */
(function () {
    'use strict';

    if (typeof YT !== 'object' || typeof NS !== 'object' || NS.pipInstalled) return;

    // Yalnizca YouTube'da. Kullanici scriptleri her sayfaya enjekte ediliyor;
    // Google giris cercevelerine dugme eklemek isimiz degil.
    if (!/(^|\.)youtube\.com$/.test(location.hostname)) return;

    NS.pipInstalled = true;
    NS.pipTicks = 0;
    NS.pipError = '';

    var MODE = 'picture-in-picture';

    // ui.js yuklenmediyse hicbir sey kurmuyoruz. Onceki surumde `ui` bir kez
    // yakalanip her yerde korumasiz kullaniliyordu: eksikse dongu her turda
    // "Cannot read properties of undefined" atiyor, sebebi yaniltici gorunuyor
    // ve `ui` onbelleklendigi icin sonradan gelse bile toparlanmiyordu.
    var ui = NS.ui;
    if (!ui) {
        NS.pipError = 'ui.js yuklenmedi';
        return;
    }

    /**
     * Sayfada birden fazla <video> olabiliyor (kucuk onizlemeler, reklam
     * oynaticisi...). En buyuk alani kaplayan, oynatilabilir olani seciyoruz.
     *
     * Olcum (clientWidth) yalnizca birden fazla aday varsa yapiliyor: yerlesimi
     * senkron hesaplatiyor ve izleme sayfasinda neredeyse her zaman tek video
     * var. getElementsByTagName, WebKit'in onbellekledigi canli koleksiyonu
     * donduruyor; DOM degismediyse querySelectorAll gibi agaci bastan taramiyor.
     */
    function video() {
        var all = document.getElementsByTagName('video');
        var ready = [];
        for (var i = 0; i < all.length; i++) {
            if (all[i].readyState) ready.push(all[i]);
        }
        if (ready.length < 2) return ready[0] || null;

        var best = null;
        var bestArea = -1;
        for (var j = 0; j < ready.length; j++) {
            var v = ready[j];
            var area = (v.clientWidth || 0) * (v.clientHeight || 0);
            if (area > bestArea) { best = v; bestArea = area; }
        }
        return best;
    }

    /**
     * YouTube PiP'i kapatmak icin bu bayragi kullaniyor. Ayarli kaldigi surece
     * webkitSetPresentationMode sessizce hicbir sey yapmiyor.
     */
    function allowPip(v) {
        if (!v) return;
        try {
            if (v.disablePictureInPicture) v.disablePictureInPicture = false;
            if (v.hasAttribute('disablepictureinpicture')) {
                v.removeAttribute('disablepictureinpicture');
            }
        } catch (e) { /* yoksay */ }
    }

    function inPip(v) {
        return !!v && v.webkitPresentationMode === MODE;
    }

    function inFullscreen(v) {
        return (!!v && v.webkitPresentationMode === 'fullscreen') ||
            !!document.fullscreenElement ||
            !!document.webkitFullscreenElement;
    }

    /** Standart PiP simgesi: cerceve icinde kucuk bir pencere. */
    function draw(btn) {
        var screen = ui.box({
            position: 'relative', display: 'block',
            width: '19px', height: '15px',
            border: '1.8px solid currentColor',
            'border-radius': '3px', 'box-sizing': 'border-box'
        });
        screen.appendChild(ui.box({
            position: 'absolute', right: '1px', bottom: '1px',
            width: '9px', height: '7px',
            background: 'currentColor', 'border-radius': '1px'
        }));
        btn.appendChild(screen);
    }

    function onClick() {
        var v = video();
        if (!v) return;
        allowPip(v);

        var target = inPip(v) ? 'inline' : MODE;

        if (typeof v.webkitSetPresentationMode === 'function') {
            try {
                v.webkitSetPresentationMode(target);
                return;
            } catch (e) { /* asagidaki yedege dus */ }
        }

        // Yedek: standart API. Bazi WebKit surumlerinde webkitSetPresentationMode
        // yok ama bu var.
        try {
            if (target === MODE && typeof v.requestPictureInPicture === 'function') {
                var p = v.requestPictureInPicture();
                if (p && p.catch) p.catch(function () { /* yoksay */ });
            } else if (target === 'inline' && document.exitPictureInPicture) {
                document.exitPictureInPicture();
            }
        } catch (e) { /* yoksay */ }
    }

    function sync() {
        // Yatayda izleme sayfasinda YouTube'un ust cubugu gizlenip oynatici
        // ekranin tamamina buyutuluyor (bkz. ui.immersive). Erken donusten
        // ONCE: izleme sayfasindan cikildiginda da kapanmasi gerekiyor.
        ui.immersive(ui.onWatchPage() && ui.isLandscape());

        // Izleme sayfasi disinda dugmeyi hic OLUSTURMUYORUZ. Onceki surumde
        // once olusturulup sonra gizleniyordu, yani ana akista ve giris
        // cercevelerinde bile DOM'a bir node ekleniyordu.
        if (!ui.onWatchPage()) {
            var existing = document.getElementById('yt-no-ads-pip');
            if (existing) ui.place(existing, false, 0);
            return;
        }

        var v = video();
        allowPip(v);

        var btn = ui.button({
            id: 'yt-no-ads-pip',
            label: 'Resim içinde resim',
            draw: draw,
            onClick: onClick
        });

        // slot 0: en alttaki dugme. Yatayda hic gosterilmiyor: orada oynatici
        // ekrani kapliyor ve dugme YouTube'un kendi kontrollerinin (olculdu:
        // tam ekran dugmesinin) uzerine biniyor. Bkz. ui.isLandscape.
        ui.place(btn, !!v && !inPip(v) && !inFullscreen(v) && !ui.isLandscape(), 0);
    }

    /**
     * sync() bir istisna atarsa setInterval onu sessizce yutuyor ve disaridan
     * sebebi anlasilmaz oluyor. Burada yakalayip tani ekranina tasiyoruz.
     */
    function tick() {
        NS.pipTicks++;
        // Sayfa gorunmezken (uygulama arka planda, PiP'te ses caliyor) dugme
        // kimseye gorunmuyor; DOM'a dokunmak yalnizca pil yakar. Geri
        // donuldugunde visibilitychange hemen bir tur calistiriyor.
        if (document.hidden || NS.backgrounded) return;
        try {
            sync();
        } catch (e) {
            NS.pipError = (e && (e.name + ': ' + e.message)) || String(e);
        }
    }

    setInterval(tick, 1000);
    document.addEventListener('DOMContentLoaded', tick);

    // Durum degisimlerinde saniyeyi beklemeden guncelle: PiP'e girip cikinca
    // ya da tam ekrana gecince dugme hemen saklanip gorunsun. Video olaylari
    // kabarcik yapmiyor, bu yuzden yakalama asamasinda (true) dinleniyor.
    ['webkitpresentationmodechanged', 'fullscreenchange',
     'webkitfullscreenchange', 'visibilitychange'].forEach(function (type) {
        document.addEventListener(type, tick, true);
    });

    // Yon degisimi de beklemeden: yataya donunce dugme bir saniye boyunca
    // oynaticinin kontrollerinin uzerinde durmasin.
    window.addEventListener('orientationchange', tick, true);
    window.addEventListener('resize', tick, true);
    // ui.isLandscape cihaz yonune de bakiyor (1.32); o, gorunum alanindan
    // sonra degisebiliyor.
    try {
        var orientation = window.screen && window.screen.orientation;
        if (orientation && typeof orientation.addEventListener === 'function') {
            orientation.addEventListener('change', tick);
        }
    } catch (e) { /* yoksay */ }

    // Sayfa ici gezinme (yatayken baska videoya gecmek, geri donmek): ust cubuk
    // ve dugme bir saniye yanlis durumda kalmasin. Masaustu ve mobil sitenin
    // olay adlari farkli; ikisi de dinleniyor.
    ['yt-navigate-finish', 'state-navigateend'].forEach(function (type) {
        document.addEventListener(type, tick, true);
    });
})();

    })(YT, NS);

    // ---- YTMusic/music.js ----
    (function (YT, NS) {
/*
 * YouTube Music'e ozel sayfa betigi (YTM NoAds 1.0).
 *
 *   1. "YouTube Music uygulamasinda ac" yonlendirmelerini kapatma.
 *   2. Calan sarkinin kimligi <html>'de: player.js (kaldigi yer, muzik disi
 *      bolumler) ayri dunyada, oynaticiya soramiyor (1.9).
 *   3. Uyku zamanlayicisi (1.9; dugmesi musicui.js'te).
 *
 * Arka planda calma 1.9'dan beri YTNoAds/background.js'te (YouTube uygulamasi da
 * kullaniyor); bu dosyadan once yukleniyor.
 *
 * Reklamlar burada degil: adblock.js (YT NoAds ile ortak) oynatici cevabindan
 * reklam alanlarini siliyor. YouTube Music'in cevabi reklamlari normal
 * YouTube'la ayni alanlarda tasiyor (playerAds, adPlacements, adSlots,
 * adBreakHeartbeatParams; 2026-12-13 olculdu) ve adblock.js enjekte edilince
 * uc sarkinin ucu de reklamsiz basladi.
 *
 * Sayfanin kendi dunyasinda ve belge basinda calisiyor.
 */
(function () {
    'use strict';

    if (typeof YT !== 'object' || typeof NS !== 'object' || NS.musicInstalled) return;
    if (!/(^|\.)youtube\.com$/.test(location.hostname)) return;
    NS.musicInstalled = true;

    // Tani (Web Denetcisi ile okunuyor).
    NS.promosClosed = 0;        // kapatilan "uygulamada ac" penceresi / girisi

    // ---------------------------------------------------------------
    // 1. "Uygulamada ac" yonlendirmeleri
    // ---------------------------------------------------------------
    //
    // Olculen (iPhone kimligiyle):
    //   * sarki acilinca "YouTube Music uygulamasinda ac" penceresi
    //     (ytmusic-popup-container > tp-yt-paper-dialog, "Simdi degil" / "Ac"),
    //   * yan menude "Uygulamayi Ac" girisi (ytmusic-guide-entry-renderer),
    //   * 1.6: ust cubukta logonun yaninda "Uygulamayi Ac" dugmesi
    //     (a.app-install-link). Yalnizca oturum acikken; telefonda olculdu.
    // Siniflari baska pencerelerle ortak (calma listesine ekle vb.): metinle
    // taniniyor. Pencerede YouTube'un kendi "Simdi degil"ine basiliyor ki
    // sayfanin durumu tutarli kalsin; dugme bulunamazsa pencere gizleniyor.
    var APP_PROMPT = /uygulamas[ıi]nda a[cç]|uygulamas[ıi]n[ıi] a[cç]|open (it )?in the youtube music app|open youtube music app/i;
    var APP_ENTRY = /^\s*(uygulamay[ıi] a[cç]|open app|get the app)\s*$/i;
    var NOT_NOW = /^\s*(şimdi değil|simdi degil|not now|hayır|no thanks)\s*$/i;

    function hide(el) {
        try { el.style.setProperty('display', 'none', 'important'); } catch (e) { /* yoksay */ }
    }

    function shown(el) {
        if (el.getAttribute('aria-hidden') === 'true') return false;
        try { return getComputedStyle(el).display !== 'none'; } catch (e) { return true; }
    }

    // Ayni tp-yt-paper-dialog ogesi baska pencereler icin de yeniden
    // kullaniliyor (calma listesine ekle vb.). Bu yuzden kalici isaret yok:
    // yalnizca gorunur ve yonlendirme olan pencereye dokunuluyor; yedek olarak
    // gizlenen pencerenin icerigi degisince gizleme geri aliniyor.
    function closePrompts() {
        var dialogs = document.querySelectorAll('tp-yt-paper-dialog');
        for (var i = 0; i < dialogs.length; i++) {
            var dialog = dialogs[i];
            var isPrompt = APP_PROMPT.test(dialog.textContent || '');
            if (dialog.hasAttribute('data-ytna-hidden')) {
                if (!isPrompt) {
                    dialog.removeAttribute('data-ytna-hidden');
                    try { dialog.style.removeProperty('display'); } catch (e) { /* yoksay */ }
                    var shade = document.querySelector('tp-yt-iron-overlay-backdrop');
                    if (shade) try { shade.style.removeProperty('display'); } catch (e) { /* yoksay */ }
                }
                continue;
            }
            if (!isPrompt || !shown(dialog)) continue;
            var buttons = dialog.querySelectorAll('button');
            var clicked = false;
            for (var b = 0; b < buttons.length; b++) {
                if (NOT_NOW.test(buttons[b].textContent || '')) {
                    try { buttons[b].click(); clicked = true; } catch (e) { /* yoksay */ }
                    break;
                }
            }
            if (!clicked) {
                dialog.setAttribute('data-ytna-hidden', '1');
                hide(dialog);
                var backdrop = document.querySelector('tp-yt-iron-overlay-backdrop');
                if (backdrop) hide(backdrop);
            }
            NS.promosClosed++;
        }
        var entries = document.querySelectorAll('ytmusic-guide-entry-renderer');
        for (var j = 0; j < entries.length; j++) {
            if (!entries[j].getAttribute('data-ytna-closed') && APP_ENTRY.test(entries[j].textContent || '')) {
                entries[j].setAttribute('data-ytna-closed', '1');
                hide(entries[j]);
                NS.promosClosed++;
            }
        }
        var links = document.querySelectorAll('a.app-install-link');
        for (var l = 0; l < links.length; l++) {
            if (links[l].getAttribute('data-ytna-closed')) continue;
            links[l].setAttribute('data-ytna-closed', '1');
            hide(links[l]);
            NS.promosClosed++;
        }
    }

    var pending = false;
    function schedule() {
        if (pending) return;
        pending = true;
        setTimeout(function () {
            pending = false;
            try { closePrompts(); } catch (e) { /* yoksay */ }
        }, 250);
    }

    if (typeof MutationObserver === 'function') {
        new MutationObserver(schedule).observe(document, { childList: true, subtree: true });
    }

    // Testler icin.
    NS.musicClosePrompts = closePrompts;

    // Bundan sonrasi yalnizca YouTube Music (betik Safari surumunde
    // m.youtube.com'da da calisiyor).
    if (location.hostname !== 'music.youtube.com') return;

    // ---------------------------------------------------------------
    // 2. Calan sarki
    // ---------------------------------------------------------------
    //
    // Kimlik oynaticida sarkinin verisi gelmeden once degisiyor; o arada okunan
    // saniye onceki sarkinin. Bu yuzden yalnizca yeni kaynagin bilgisi gelince
    // yaziliyor.
    function player() { return document.getElementById('movie_player'); }

    function attribute(name, value) {
        var root = document.documentElement;
        if (!root) return;
        if (!value) {
            if (root.hasAttribute(name)) root.removeAttribute(name);
        } else if (root.getAttribute(name) !== value) {
            root.setAttribute(name, value);
        }
    }

    function song() {
        var root = document.documentElement;
        return (root && root.getAttribute('data-ytna-song')) || '';
    }

    function publishSong() {
        var p = player(), data = null;
        try { data = p && p.getVideoData && p.getVideoData(); } catch (e) { /* yoksay */ }
        if (!data || !data.video_id) return;
        attribute('data-ytna-song', String(data.video_id));
        attribute('data-ytna-list', data.list ? String(data.list) : '');
    }

    ['loadedmetadata', 'durationchange', 'playing'].forEach(function (type) {
        document.addEventListener(type, function () {
            try { publishSong(); } catch (e) { /* yoksay */ }
        }, true);
    });

    // ---------------------------------------------------------------
    // 3. Uyku zamanlayicisi
    // ---------------------------------------------------------------
    //
    // Sure dolunca ya da sarki bitince calma duraklatiliyor. Sayfa arka
    // plandayken setInterval seyrekleser, o yuzden asil saat timeupdate: calma
    // surdukce geliyor. Kalan sure <html data-ytna-sleep>'te; musicui.js
    // dugmenin yazisini oradan aliyor.
    var TRACK_END = 0.6;      // sn: sarkinin bitmesine bu kadar kala duraklat
    var TRACK_NEAR = 5;       // sn: buradayken sarki degistiyse kendisi bitmistir
    var sleep = null;         // { until: ms } | { song: kimlik, left: sn }
    var sleepTimer = null;
    NS.sleepPauses = 0;       // tani

    function mainVideo() {
        var p = player();
        return (p && p.querySelector && p.querySelector('video')) || document.querySelector('video');
    }

    function sleepNow() {
        NS.sleepSet(0);
        var video = mainVideo();
        if (!video || video.paused) return;
        NS.sleepPauses++;
        // background.js bu duraklatmayi WebKit'inki sanip geri almasin.
        if (NS.userPause) NS.userPause();
        var p = player();
        if (p && typeof p.pauseVideo === 'function') p.pauseVideo();
        else video.pause();
    }

    function checkSleep() {
        if (!sleep) return;
        if (sleep.until) {
            var left = sleep.until - Date.now();
            if (left <= 0) sleepNow();
            else attribute('data-ytna-sleep', String(Math.ceil(left / 60000)));
            return;
        }
        var video = mainVideo();
        if (!video || !isFinite(video.duration) || !(video.duration > 0)) return;
        if (sleep.song !== song()) {
            // Sarki bitip sonrakine gecildiyse hemen dur; kullanici kendisi
            // gectiyse yeni sarkinin sonu bekleniyor.
            if (sleep.song && sleep.left < TRACK_NEAR) { sleepNow(); return; }
            sleep.song = song();
        }
        sleep.left = video.duration - video.currentTime;
        if (sleep.left <= TRACK_END) sleepNow();
    }

    /** Dakika, 'track' (sarkinin sonu) ya da 0 (kapat). */
    NS.sleepSet = function (mode) {
        clearInterval(sleepTimer);
        sleepTimer = null;
        sleep = mode === 'track' ? { song: song(), left: Infinity }
            : mode > 0 ? { until: Date.now() + mode * 60000 } : null;
        attribute('data-ytna-sleep', mode === 'track' ? 'track' : sleep ? String(mode) : '');
        if (sleep) sleepTimer = setInterval(checkSleep, 1000);
    };

    document.addEventListener('timeupdate', function () {
        try { checkSleep(); } catch (e) { /* yoksay */ }
    }, true);
})();

    })(YT, NS);

    // ---- web uygulamasi modu gostergesi ----

    (function () {
        if (window.navigator.standalone !== true) return;
        try {
            if (sessionStorage.getItem('ytna-badge')) return;
            sessionStorage.setItem('ytna-badge', '1');
        } catch (e) { /* yoksay */ }
        function show() {
            var el = document.createElement('div');
            el.textContent = 'YT NoAds etkin';
            var css = { position: 'fixed', left: '50%', bottom: 'calc(env(safe-area-inset-bottom) + 72px)',
                transform: 'translateX(-50%)', 'z-index': '2147483647', padding: '8px 14px',
                'border-radius': '16px', background: 'rgba(40,40,40,.92)', color: '#fff',
                font: '600 13px -apple-system, system-ui, sans-serif', 'pointer-events': 'none' };
            for (var k in css) { try { el.style.setProperty(k, css[k], 'important'); } catch (e) { /* yoksay */ } }
            document.body.appendChild(el);
            setTimeout(function () { if (el.parentNode) el.parentNode.removeChild(el); }, 2500);
        }
        if (document.body) show(); else document.addEventListener('DOMContentLoaded', show);
    })();

})();
