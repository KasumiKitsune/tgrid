(function () {
  'use strict';

  var isCrawler = !!(
    navigator.webdriver ||
    /bingbot|msnbot|adidxbot|googlebot|baiduspider|yandex|duckduckbot|slurp|applebot|bot\b|crawl|spider|headless/i.test(
      navigator.userAgent || ''
    )
  );
  var prefersReduced =
    isCrawler ||
    Boolean(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches);

  /* ============================================================
     1. SCROLL REVEAL, GPU TIME-RULER & CHAPTER RAIL VERNIER
  ============================================================ */
  var revealEls = document.querySelectorAll('[data-reveal]');
  if ('IntersectionObserver' in window && !prefersReduced) {
    var io = new IntersectionObserver(
      function (entries) {
        entries.forEach(function (entry) {
          if (entry.isIntersecting) {
            entry.target.classList.add('is-visible');
            io.unobserve(entry.target);
          }
        });
      },
      { threshold: 0.1, rootMargin: '0px 0px -20px 0px' }
    );
    revealEls.forEach(function (el) {
      io.observe(el);
    });
  } else {
    revealEls.forEach(function (el) {
      el.classList.add('is-visible');
    });
  }

  var scrollBar = document.getElementById('scrollProgress');
  var railVernier = document.getElementById('railVernier');
  var sectionIds = ['hero', 'mandarin-ipa', 'klatt-lf-synth', 'faq'];
  var sectionEls = sectionIds
    .map(function (id) {
      return document.getElementById(id);
    })
    .filter(Boolean);
  var railItems = Array.prototype.slice.call(document.querySelectorAll('.rail-item'));
  var scrollRafPending = false;
  var lastActiveSection = '';

  function syncRail(activeId) {
    var activeRailEl = null;
    railItems.forEach(function (a) {
      var isCur = a.getAttribute('href') === '#' + activeId;
      a.classList.toggle('is-active', isCur);
      if (isCur) activeRailEl = a;
    });
    if (railVernier && activeRailEl && activeRailEl.offsetHeight > 0) {
      var vy = activeRailEl.offsetTop + (activeRailEl.offsetHeight - 18) / 2;
      railVernier.style.transform = 'translate3d(0, ' + vy.toFixed(1) + 'px, 0)';
    }
  }

  function updateScrollUI() {
    scrollRafPending = false;
    var scrollTop = window.scrollY || document.documentElement.scrollTop || 0;
    var maxScroll = Math.max(1, document.documentElement.scrollHeight - window.innerHeight);
    var ratio = Math.min(1, Math.max(0, scrollTop / maxScroll));
    if (scrollBar) {
      scrollBar.style.transform = 'scaleX(' + ratio.toFixed(4) + ')';
    }

    var activeId = 'hero';
    var triggerY = scrollTop + 150;
    for (var i = 0; i < sectionEls.length; i++) {
      if (sectionEls[i].offsetTop <= triggerY) {
        activeId = sectionEls[i].id;
      }
    }
    if (activeId !== lastActiveSection) {
      lastActiveSection = activeId;
      syncRail(activeId);
    }
  }

  function requestScrollTick() {
    if (!scrollRafPending) {
      scrollRafPending = true;
      requestAnimationFrame(updateScrollUI);
    }
  }

  window.addEventListener('scroll', requestScrollTick, { passive: true });
  window.addEventListener(
    'resize',
    function () {
      lastActiveSection = '';
      requestScrollTick();
    },
    { passive: true }
  );
  updateScrollUI();

  /* ============================================================
     2. CALIPER-STRETCH & INVERSE CLIP-PATH SEGMENTED CONTROLS
  ============================================================ */
  function initSegmented(containerId, onChange) {
    var wrap = document.getElementById(containerId);
    if (!wrap) return null;
    var slider = wrap.querySelector('.seg-slider');
    var buttons = Array.prototype.slice.call(wrap.querySelectorAll('.seg-btn'));
    if (!buttons.length) return null;

    var overlay = document.createElement('div');
    overlay.className = 'seg-clip-overlay';
    overlay.setAttribute('aria-hidden', 'true');
    var overlayLabels = buttons.map(function (b) {
      var sp = document.createElement('span');
      sp.className = 'seg-clip-label';
      sp.textContent = b.textContent;
      overlay.appendChild(sp);
      return sp;
    });
    wrap.appendChild(overlay);
    wrap.classList.add('has-clip-overlay');
    if (slider) slider.style.opacity = '0';

    var curL = 2;
    var curR = 2;
    var targetL = 2;
    var targetR = 2;
    var dirRight = true;
    var segRaf = 0;
    var lastSegTs = 0;

    function applyGeometry(l, r, totalW) {
      var rightInset = Math.max(0, totalW - r);
      overlay.style.clipPath = 'inset(2px ' + rightInset.toFixed(1) + 'px 2px ' + l.toFixed(1) + 'px)';
      if (slider) {
        var w = Math.max(4, r - l);
        slider.style.transform =
          'translate3d(' + l.toFixed(1) + 'px, 0, 0) scaleX(' + (w / 100).toFixed(4) + ')';
      }
    }

    function stepSeg(now) {
      var dt = Math.min(0.04, (now - lastSegTs) / 1000);
      lastSegTs = now;
      var totalW = wrap.clientWidth || 200;

      var rateLead = Math.min(1, dt * 26);
      var rateTrail = Math.min(1, dt * 15);
      var rateL = dirRight ? rateTrail : rateLead;
      var rateR = dirRight ? rateLead : rateTrail;

      curL += (targetL - curL) * rateL;
      curR += (targetR - curR) * rateR;

      if (Math.abs(targetL - curL) < 0.25 && Math.abs(targetR - curR) < 0.25) {
        curL = targetL;
        curR = targetR;
        applyGeometry(curL, curR, totalW);
        segRaf = 0;
        return;
      }
      applyGeometry(curL, curR, totalW);
      segRaf = requestAnimationFrame(stepSeg);
    }

    function measureActive(activeBtn, immediate) {
      if (!activeBtn) return;
      var totalW = wrap.clientWidth || 200;
      var nextL = activeBtn.offsetLeft;
      var nextR = nextL + activeBtn.offsetWidth;
      if (nextR <= nextL) return;

      dirRight = nextL >= curL;
      targetL = nextL;
      targetR = nextR;

      if (immediate || prefersReduced) {
        if (segRaf) {
          cancelAnimationFrame(segRaf);
          segRaf = 0;
        }
        curL = nextL;
        curR = nextR;
        applyGeometry(curL, curR, totalW);
      } else if (!segRaf) {
        lastSegTs = performance.now();
        segRaf = requestAnimationFrame(stepSeg);
      }
    }

    function activate(btn, emit, immediate) {
      var prevIdx = buttons.indexOf(wrap.querySelector('.seg-btn.is-active'));
      var nextIdx = buttons.indexOf(btn);
      buttons.forEach(function (b, idx) {
        var isCur = b === btn;
        b.classList.toggle('is-active', isCur);
        if (b.getAttribute('role') === 'tab') {
          b.setAttribute('aria-selected', isCur ? 'true' : 'false');
        }
        if (overlayLabels[idx]) {
          overlayLabels[idx].textContent = b.textContent;
        }
      });
      measureActive(btn, Boolean(immediate));
      if (!immediate && btn && typeof btn.scrollIntoView === 'function') {
        var scroller = wrap.closest('.code-tabs-scroll, .seg-scroll-wrap, .persona-switcher-wrap');
        if (scroller && scroller.scrollWidth > scroller.clientWidth + 2) {
          btn.scrollIntoView({ behavior: prefersReduced ? 'auto' : 'smooth', inline: 'nearest', block: 'nearest' });
        }
      }
      if (emit && onChange) onChange(btn, nextIdx, prevIdx);
    }

    buttons.forEach(function (btn) {
      btn.addEventListener('click', function () {
        activate(btn, true, false);
      });
    });

    var initActive = wrap.querySelector('.seg-btn.is-active') || buttons[0];
    measureActive(initActive, true);
    if (document.fonts && document.fonts.ready) {
      document.fonts.ready.then(function () {
        measureActive(wrap.querySelector('.seg-btn.is-active') || buttons[0], true);
      });
    }
    window.addEventListener(
      'resize',
      function () {
        measureActive(wrap.querySelector('.seg-btn.is-active') || buttons[0], true);
      },
      { passive: true }
    );

    return { activate: activate, measure: measureActive };
  }

  /* Sync subtle right fade mask on horizontally scrollable tab/control bars */
  function initScrollFade(selector) {
    var nodes = Array.prototype.slice.call(document.querySelectorAll(selector));
    if (!nodes.length) return;
    function syncAll() {
      nodes.forEach(function (el) {
        var canRight = el.scrollWidth - el.clientWidth - el.scrollLeft > 4;
        el.classList.toggle('is-scrollable', canRight);
      });
    }
    nodes.forEach(function (el) {
      el.addEventListener('scroll', syncAll, { passive: true });
    });
    window.addEventListener('resize', syncAll, { passive: true });
    if (document.fonts && document.fonts.ready) {
      document.fonts.ready.then(syncAll);
    }
    syncAll();
  }

  initScrollFade('.code-tabs-scroll, .seg-scroll-wrap, .persona-switcher-wrap');

  /* ============================================================
     3. HERO SWISS ACOUSTIC-TO-IPA LIVE SPECIMEN ANIMATION
  ============================================================ */
  var heroSvg = document.getElementById('heroSpecimenSvg');
  var heroLfWave = document.getElementById('heroLfWave');
  var heroF1Path = document.getElementById('heroF1Path');
  var heroF2Path = document.getElementById('heroF2Path');
  var heroF3Path = document.getElementById('heroF3Path');
  var heroPlayhead = document.getElementById('heroPlayhead');
  var heroTimeReadout = document.getElementById('heroTimeReadout');
  var heroTierBoxes = heroSvg
    ? Array.prototype.slice.call(heroSvg.querySelectorAll('.svg-tier-box'))
    : [];

  function buildLfTrain(phase) {
    var d = '';
    var xStart = 8;
    var xEnd = 512;
    var period = 36;
    var baseY = 54;
    for (var x = xStart; x <= xEnd; x += 2) {
      var u = (((x - xStart + phase * 18) % period) + period) % period;
      var norm = u / period;
      var val = 0;
      if (norm < 0.52) {
        val = -Math.sin((norm / 0.52) * Math.PI) * 16.5;
      } else if (norm < 0.68) {
        var r = (norm - 0.52) / 0.16;
        val = Math.sin(r * Math.PI) * 23.5;
      } else {
        var decay = (norm - 0.68) / 0.32;
        val = Math.exp(-decay * 5.2) * 3.5;
      }
      var env = 0.72 + 0.28 * Math.sin(((x - xStart) / (xEnd - xStart)) * Math.PI);
      var y = baseY + val * env;
      d += (x === xStart ? 'M' : 'L') + x.toFixed(1) + ',' + y.toFixed(1) + ' ';
    }
    return d;
  }

  function buildFormantCurve(basePts, phase, amp) {
    var d = '';
    for (var i = 0; i <= 50; i++) {
      var t = i / 50;
      var x = 8 + t * 504;
      var seg = t * (basePts.length - 1);
      var idx = Math.min(basePts.length - 2, Math.floor(seg));
      var frac = seg - idx;
      var smooth = frac * frac * (3 - 2 * frac);
      var baseY = basePts[idx] + (basePts[idx + 1] - basePts[idx]) * smooth;
      var drift = Math.sin(t * Math.PI * 3 + phase) * amp;
      var y = baseY + drift;
      d += (i === 0 ? 'M' : 'L') + x.toFixed(1) + ',' + y.toFixed(1) + ' ';
    }
    return d;
  }

  var f1Anchors = [166, 162, 148, 154, 146, 152, 156];
  var f2Anchors = [122, 128, 144, 138, 150, 146, 142];
  var f3Anchors = [112, 114, 126, 121, 130, 128, 126];

  function renderHeroFrame(sec) {
    if (!heroLfWave) return;
    heroLfWave.setAttribute('d', buildLfTrain(sec * 0.9));
    if (heroF1Path) heroF1Path.setAttribute('d', buildFormantCurve(f1Anchors, sec * 1.1, 1.8));
    if (heroF2Path) heroF2Path.setAttribute('d', buildFormantCurve(f2Anchors, sec * 0.85 + 1.2, 2.2));
    if (heroF3Path) heroF3Path.setAttribute('d', buildFormantCurve(f3Anchors, sec * 0.7 + 2.4, 1.5));

    var cycle = (sec % 6.2) / 6.2;
    var px = 8 + cycle * 504;
    if (heroPlayhead) {
      heroPlayhead.setAttribute('transform', 'translate(' + px.toFixed(1) + ', 0)');
    }
    if (heroTimeReadout) {
      heroTimeReadout.textContent = 't = ' + (cycle * 0.78).toFixed(3) + ' s';
    }
    var activeSeg = px < 158 ? 0 : px < 336 ? 1 : 2;
    heroTierBoxes.forEach(function (box, idx) {
      box.classList.toggle('is-lit', idx === activeSeg);
    });
  }

  renderHeroFrame(0.35);

  if (heroSvg && !prefersReduced) {
    var heroVisible = true;
    var heroStart = performance.now();
    var heroRafId = 0;

    function tickHero(now) {
      if (!heroVisible) {
        heroRafId = 0;
        return;
      }
      renderHeroFrame((now - heroStart) / 1000);
      heroRafId = requestAnimationFrame(tickHero);
    }

    if ('IntersectionObserver' in window) {
      var heroIo = new IntersectionObserver(
        function (entries) {
          heroVisible = Boolean(entries[0] && entries[0].isIntersecting);
          if (heroVisible && !heroRafId) {
            heroRafId = requestAnimationFrame(tickHero);
          }
        },
        { threshold: 0.05 }
      );
      heroIo.observe(heroSvg);
    }
    heroRafId = requestAnimationFrame(tickHero);
  }

  /* ============================================================
     4. INTERACTIVE PHONOLOGY LAB (MANDARIN-IPA VERIFIED DATASET)
  ============================================================ */
  var SCHOOL_NOTES = {
    sinological: {
      html: '<strong>汉学派 Sinological：</strong>采用赵元任/罗常培传统舌尖元音 <code>ɿ / ʅ</code>、卷舌塞擦音 <code>ʈʂ / ʐ</code> 与单韵母 <code>ɤ</code>，贴合汉语方言学与普通话教材惯例。',
      opt: "ipaPreset: 'sinological'"
    },
    broad: {
      html: '<strong>宽式 Broad：</strong>采用国际音标协会通用宽式 <code>ɹ̩ / ɻ̩</code>、<code>tʂ / ɻ</code> 与 ASCII <code>g</code>，便于跨语言对比与通用语料库标注。',
      opt: "ipaPreset: 'broad'"
    },
    strict: {
      html: '<strong>严式 Strict：</strong>启用连音弧 <code>ʈ͡ʂ / t͡ɕ / t͡s</code>、擦音成音节 <code>z̩ / ʐ̩</code>、<code>ɑʊ / ʊŋ / ɑɻ</code> 与声调条件元音缩并，精度达实验语音学标准。',
      opt: "ipaPreset: 'strict'"
    }
  };

  var PHRASE_DATA = {
    yidianr: {
      hanzi: '一点儿花儿',
      pinyin: 'yì diǎnr huār',
      ipa: {
        sinological: { base: 'i˥˩ tia˞˨˩˦ xua˞˥˥', ext: 'i˥˩ tia˞˨˩ xua˞˥˥' },
        broad: { base: 'i˥˩ tia˞˨˩˦ xua˞˥˥', ext: 'i˥˩ tia˞˨˩ xua˞˥˥' },
        strict: { base: 'i˥˩ tia˞˨˩˦ xua˞˥˥', ext: 'i˥˩ tia˞˨˩ xua˞˥˥' }
      },
      syllables: function (school, ext) {
        return [
          { ch: '一', py: 'yì', ipa: 'i˥˩', cls: 'has-rule', noteCls: 'is-amber', note: '「一」在三声前变去声 51' },
          { ch: '点儿', py: 'diǎnr', ipa: ext ? 'tia˞˨˩' : 'tia˞˨˩˦', cls: 'is-erhua', noteCls: 'is-red', note: ext ? '词法儿化 + 非句末半三声 ˨˩' : '词法儿化合并 · -n 脱落卷舌' },
          { ch: '花儿', py: 'huār', ipa: 'xua˞˥˥', cls: 'is-erhua', noteCls: 'is-red', note: '词法儿化合并 · 单音节卷舌韵' }
        ];
      }
    },
    zhanlanguan: {
      hanzi: '展览馆',
      pinyin: 'zhán lán guǎn',
      ipa: {
        sinological: { base: 'ʈʂan˧˥ lan˧˥ kuan˨˩˦', ext: 'ʈʂan˧˥ lan˧˥ kuan˨˩˦' },
        broad: { base: 'tʂan˧˥ lan˧˥ kuan˨˩˦', ext: 'tʂan˧˥ lan˧˥ kuan˨˩˦' },
        strict: { base: 'ʈ͡ʂan˧˥ lan˧˥ kuan˨˩˦', ext: 'ʈ͡ʂan˧˥ lan˧˥ kuan˨˩˦' }
      },
      syllables: function (school) {
        var init = school === 'sinological' ? 'ʈʂan˧˥' : school === 'broad' ? 'tʂan˧˥' : 'ʈ͡ʂan˧˥';
        return [
          { ch: '展', py: 'zhán', ipa: init, cls: 'has-rule', noteCls: 'is-amber', note: 'T3 2+1 韵律变调 → 阳平 35' },
          { ch: '览', py: 'lán', ipa: 'lan˧˥', cls: 'has-rule', noteCls: 'is-amber', note: 'T3 2+1 韵律变调 → 阳平 35' },
          { ch: '馆', py: 'guǎn', ipa: 'kuan˨˩˦', cls: '', noteCls: '', note: '句末保留全上声 214' }
        ];
      }
    },
    zhilaohu: {
      hanzi: '纸老虎',
      pinyin: 'zhǐ láo hǔ',
      ipa: {
        sinological: { base: 'ʈʂʅ˨˩˦ lau˧˥ xu˨˩˦', ext: 'ʈʂʅ˨˩ lau˧˥ xu˨˩˦' },
        broad: { base: 'tʂɻ̩˨˩˦ lau˧˥ xu˨˩˦', ext: 'tʂɻ̩˨˩ lau˧˥ xu˨˩˦' },
        strict: { base: 'ʈ͡ʂʐ̩˨˩˦ lɑʊ˧˥ xu˨˩˦', ext: 'ʈ͡ʂʐ̩˨˩ lɑʊ˧˥ xu˨˩˦' }
      },
      syllables: function (school, ext) {
        var zhi =
          school === 'sinological'
            ? ext ? 'ʈʂʅ˨˩' : 'ʈʂʅ˨˩˦'
            : school === 'broad'
            ? ext ? 'tʂɻ̩˨˩' : 'tʂɻ̩˨˩˦'
            : ext ? 'ʈ͡ʂʐ̩˨˩' : 'ʈ͡ʂʐ̩˨˩˦';
        var lao = school === 'strict' ? 'lɑʊ˧˥' : 'lau˧˥';
        return [
          { ch: '纸', py: 'zhǐ', ipa: zhi, cls: 'has-rule', noteCls: 'is-amber', note: ext ? 'T3 1+2 首字保上 + 半三声 ˨˩' : 'T3 1+2 词界感知 · 舌尖后元音' },
          { ch: '老', py: 'láo', ipa: lao, cls: 'has-rule', noteCls: 'is-amber', note: '双音词首字变阳平 35' },
          { ch: '虎', py: 'hǔ', ipa: 'xu˨˩˦', cls: '', noteCls: '', note: '句末保留全上声 214' }
        ];
      }
    },
    kanbujian: {
      hanzi: '看不见',
      pinyin: 'kàn bu jiàn',
      ipa: {
        sinological: { base: 'kʰan˥˩ pu tɕiɛn˥˩', ext: 'kʰan˥˩ bu tɕiɛn˥˩' },
        broad: { base: 'kʰan˥˩ pu tɕian˥˩', ext: 'kʰan˥˩ bu tɕian˥˩' },
        strict: { base: 'kʰan˥˩ pu t͡ɕiɛn˥˩', ext: 'kʰan˥˩ bu t͡ɕiɛn˥˩' }
      },
      syllables: function (school, ext) {
        var jian = school === 'sinological' ? 'tɕiɛn˥˩' : school === 'broad' ? 'tɕian˥˩' : 't͡ɕiɛn˥˩';
        return [
          { ch: '看', py: 'kàn', ipa: 'kʰan˥˩', cls: '', noteCls: '', note: '动词去声 51 原调' },
          { ch: '不', py: 'bu', ipa: ext ? 'bu' : 'pu', cls: 'is-neutral', noteCls: 'is-blue', note: ext ? 'V-不-C 轻声 + 清塞音浊化 [b]' : 'V-不-C 潜在补语轻声化' },
          { ch: '见', py: 'jiàn', ipa: jian, cls: '', noteCls: '', note: school === 'broad' ? '宽式韵腹 [a]' : '介音后高化韵腹 [ɛ]' }
        ];
      }
    },
    ertong: {
      hanzi: '儿童与花儿',
      pinyin: 'ér tóng yǔ huār',
      ipa: {
        sinological: { base: 'ɚ˧˥ tʰuŋ˧˥ y˨˩˦ xua˞˥˥', ext: 'ɚ˧˥ tʰuŋ˧˥ y˨˩ xua˞˥˥' },
        broad: { base: 'ɚ˧˥ tʰuŋ˧˥ y˨˩˦ xua˞˥˥', ext: 'ɚ˧˥ tʰuŋ˧˥ y˨˩ xua˞˥˥' },
        strict: { base: 'ɑɻ˧˥ tʰʊŋ˧˥ y˨˩˦ xua˞˥˥', ext: 'ɑɻ˧˥ tʰʊŋ˧˥ y˨˩ xua˞˥˥' }
      },
      syllables: function (school, ext) {
        var er = school === 'strict' ? 'ɑɻ˧˥' : 'ɚ˧˥';
        var tong = school === 'strict' ? 'tʰʊŋ˧˥' : 'tʰuŋ˧˥';
        return [
          { ch: '儿', py: 'ér', ipa: er, cls: '', noteCls: '', note: '非儿化词根「儿童」独立成节' },
          { ch: '童', py: 'tóng', ipa: tong, cls: '', noteCls: '', note: school === 'strict' ? '严式圆唇近闭后元音 [ʊŋ]' : '阳平 35 原调' },
          { ch: '与', py: 'yǔ', ipa: ext ? 'y˨˩' : 'y˨˩˦', cls: ext ? 'has-rule' : '', noteCls: ext ? 'is-amber' : '', note: ext ? '非句末半三声 ˨˩' : '撮口呼圆唇前元音 [y]' },
          { ch: '花儿', py: 'huār', ipa: 'xua˞˥˥', cls: 'is-erhua', noteCls: 'is-red', note: '词法儿化合并 · 与「儿童」精准区分' }
        ];
      }
    }
  };

  var curPhraseKey = 'yidianr';
  var curSchool = 'sinological';
  var curExtra = false;

  var ipaStage = document.getElementById('ipaStage');
  var ipaHanzi = document.getElementById('ipaHanzi');
  var ipaPinyin = document.getElementById('ipaPinyin');
  var ipaOutput = document.getElementById('ipaOutput');
  var ipaSyllableGrid = document.getElementById('ipaSyllableGrid');
  var ipaSchoolDesc = document.getElementById('ipaSchoolDesc');
  var ipaOptionPreview = document.getElementById('ipaOptionPreview');
  var ipaCopyBtn = document.getElementById('ipaCopyBtn');
  var ipaExtraToggle = document.getElementById('ipaExtraToggle');
  var phrasePills = Array.prototype.slice.call(document.querySelectorAll('.phrase-pill'));
  var ipaSwitchTimer = 0;

  function renderIpaStage(animate) {
    var data = PHRASE_DATA[curPhraseKey];
    if (!data || !ipaStage) return;

    function applyDOM() {
      var ipaStr = data.ipa[curSchool][curExtra ? 'ext' : 'base'];
      if (ipaHanzi) ipaHanzi.textContent = data.hanzi;
      if (ipaPinyin) ipaPinyin.textContent = data.pinyin;
      if (ipaOutput) ipaOutput.textContent = ipaStr;

      if (ipaSyllableGrid) {
        var syls = data.syllables(curSchool, curExtra);
        ipaSyllableGrid.innerHTML = syls
          .map(function (s) {
            return (
              '<div class="syllable-card ' +
              s.cls +
              '"><div class="syl-top"><span class="syl-char">' +
              s.ch +
              '</span><span class="syl-py">' +
              s.py +
              '</span></div><div class="syl-ipa">' +
              s.ipa +
              '</div><div class="syl-note ' +
              s.noteCls +
              '">' +
              s.note +
              '</div></div>'
            );
          })
          .join('');
      }

      if (ipaSchoolDesc) ipaSchoolDesc.innerHTML = SCHOOL_NOTES[curSchool].html;
      if (ipaOptionPreview) {
        ipaOptionPreview.textContent =
          SCHOOL_NOTES[curSchool].opt +
          (curExtra ? ', halfThirdTone: true, voicingInNeutral: true' : '');
      }
    }

    if (!animate || prefersReduced) {
      applyDOM();
      return;
    }

    clearTimeout(ipaSwitchTimer);
    ipaStage.classList.add('is-switching');
    ipaSwitchTimer = setTimeout(function () {
      applyDOM();
      requestAnimationFrame(function () {
        ipaStage.classList.remove('is-switching');
      });
    }, 115);
  }

  initSegmented('ipaSchoolControl', function (btn) {
    curSchool = btn.getAttribute('data-school') || 'sinological';
    renderIpaStage(true);
  });

  phrasePills.forEach(function (pill) {
    pill.addEventListener('click', function () {
      var key = pill.getAttribute('data-phrase');
      if (!key || key === curPhraseKey) return;
      curPhraseKey = key;
      phrasePills.forEach(function (p) {
        p.classList.toggle('is-active', p === pill);
      });
      renderIpaStage(true);
    });
  });

  if (ipaExtraToggle) {
    ipaExtraToggle.addEventListener('click', function () {
      curExtra = !curExtra;
      ipaExtraToggle.setAttribute('aria-pressed', curExtra ? 'true' : 'false');
      renderIpaStage(true);
    });
  }

  if (ipaCopyBtn) {
    ipaCopyBtn.addEventListener('click', function () {
      copyTextWithFeedback(ipaOutput ? ipaOutput.textContent : '', ipaCopyBtn, '复制 IPA');
    });
  }

  /* ============================================================
     5. INTERACTIVE 6-VOICE PERSONA ACOUSTIC RACK (KLATT-LF-SYNTH)
  ============================================================ */
  var PERSONAS = {
    female: {
      id: 'female',
      title: '标准女声 · 清亮通透',
      desc: '均衡通透的标准工作室次女高音声道几何，共振峰缩放 1.00×，兼具清晰咬字与自然常态发声质感。',
      f0Hz: 232,
      f0Scale: 1.0,
      formants: [1.0, 1.0, 1.0, 1.0],
      highF: 1.0,
      rd: 0.96,
      rdDelta: 0.0,
      chest: 1.0,
      presenceDb: 0.0,
      larynxPct: 1.9,
      // /a/ base female formants in Hz: [820, 1340, 2750, 3850]
      peakHz: [820, 1340, 2750, 3850]
    },
    female_warm: {
      id: 'female_warm',
      title: '温润女声 · 柔和醇厚',
      desc: '延长咽腔比例（F2/F3 温和下移）、增强 H1 胸声基底（1.13×）与天鹅绒声门返回相（Rd +0.065），听感温暖耐听。',
      f0Hz: 205,
      f0Scale: 0.885,
      formants: [0.952, 0.93, 0.952, 0.948],
      highF: 0.942,
      rd: 1.025,
      rdDelta: 0.065,
      chest: 1.13,
      presenceDb: -0.95,
      larynxPct: 1.7,
      peakHz: [780, 1246, 2618, 3650]
    },
    female_bright: {
      id: 'female_bright',
      title: '清亮女声 · 灵动少女',
      desc: '较短声道几何（F1–F4 上移 1.06×）、敏捷喉高音高耦合（2.3%）与清脆高频谐波（+1.15 dB），音色轻快明亮。',
      f0Hz: 262,
      f0Scale: 1.13,
      formants: [1.06, 1.072, 1.055, 1.058],
      highF: 1.065,
      rd: 0.928,
      rdDelta: -0.032,
      chest: 0.89,
      presenceDb: 1.15,
      larynxPct: 2.3,
      peakHz: [869, 1436, 2901, 4073]
    },
    male: {
      id: 'male',
      title: '标准男声 · 温厚男中音',
      desc: '稳健沉着的自然男中音声道基准（F0 = 136 Hz），声门与声道阻尼均衡，适合标准语音学对比与教学示范。',
      f0Hz: 136,
      f0Scale: 1.0,
      formants: [1.0, 1.0, 1.0, 1.0],
      highF: 1.0,
      rd: 0.9,
      rdDelta: 0.0,
      chest: 1.0,
      presenceDb: 0.0,
      larynxPct: 1.7,
      // /a/ base male formants in Hz: [710, 1150, 2450, 3420]
      peakHz: [710, 1150, 2450, 3420]
    },
    male_bright: {
      id: 'male_bright',
      title: '清亮男声 · 清爽男高音',
      desc: '年轻男高音基频定位（159 Hz, 1.17×）搭配略短声道比例与 +1.15 dB 清晰高频泛音，口语节奏敏捷干脆。',
      f0Hz: 159,
      f0Scale: 1.17,
      formants: [1.062, 1.058, 1.048, 1.045],
      highF: 1.05,
      rd: 0.872,
      rdDelta: -0.028,
      chest: 0.88,
      presenceDb: 1.15,
      larynxPct: 2.1,
      peakHz: [754, 1217, 2568, 3574]
    },
    male_deep: {
      id: 'male_deep',
      title: '浑厚男声 · 磁性男低音',
      desc: '长咽腔结构（113 Hz, F1–F4 0.93×）叠加 1.15× 深沉胸腔共鸣与紧致闭合相（Rd −0.055），兼具“厚而不闷”的解说质感。',
      f0Hz: 113,
      f0Scale: 0.83,
      formants: [0.928, 0.946, 0.93, 0.936],
      highF: 0.932,
      rd: 0.845,
      rdDelta: -0.055,
      chest: 1.15,
      presenceDb: 0.45,
      larynxPct: 1.5,
      peakHz: [659, 1088, 2278, 3201]
    }
  };

  var curVoiceId = 'female';
  var personaTitle = document.getElementById('personaTitle');
  var personaIdEl = document.getElementById('personaId');
  var personaDesc = document.getElementById('personaDesc');
  var meterF0Val = document.getElementById('meterF0Val');
  var meterF0Bar = document.getElementById('meterF0Bar');
  var meterVtVal = document.getElementById('meterVtVal');
  var meterVtBar = document.getElementById('meterVtBar');
  var meterRdVal = document.getElementById('meterRdVal');
  var meterRdBar = document.getElementById('meterRdBar');
  var meterSpecVal = document.getElementById('meterSpecVal');
  var meterSpecBar = document.getElementById('meterSpecBar');
  var kvLarynx = document.getElementById('kvLarynx');
  var kvHighF = document.getElementById('kvHighF');

  // Morphing SVG elements
  var personaLfPath = document.getElementById('personaLfPath');
  var personaLfTag = document.getElementById('personaLfTag');
  var personaEnvPath = document.getElementById('personaEnvPath');
  var personaEnvFill = document.getElementById('personaEnvFill');
  var pins = [1, 2, 3, 4].map(function (i) {
    return {
      line: document.getElementById('pinF' + i),
      lbl: document.getElementById('lblF' + i)
    };
  });

  var svgCurState = {
    rd: PERSONAS.female.rd,
    presence: PERSONAS.female.presenceDb,
    peaks: PERSONAS.female.peakHz.slice()
  };
  var svgTargetState = {
    rd: PERSONAS.female.rd,
    presence: PERSONAS.female.presenceDb,
    peaks: PERSONAS.female.peakHz.slice()
  };
  var svgMorphRaf = 0;

  function renderPersonaSvg(st) {
    // 1. Fant LF Glottal Derivative Pulse morphing with Rd
    if (personaLfPath) {
      var rdNorm = (st.rd - 0.82) / 0.24; // ~0.1 (pressed/deep) .. 0.85 (velvet/warm)
      var openPeakY = 64 - (1 - rdNorm) * 14;
      var negDepthY = 166 - rdNorm * 18;
      var returnKneeX = 112 + rdNorm * 14;
      var lfD =
        'M16,112 C40,' +
        openPeakY.toFixed(1) +
        ' 76,' +
        (openPeakY - 4).toFixed(1) +
        ' 96,112 L105,' +
        negDepthY.toFixed(1) +
        ' C' +
        returnKneeX.toFixed(1) +
        ',' +
        (126 + rdNorm * 10).toFixed(1) +
        ' 128,113 148,112';
      personaLfPath.setAttribute('d', lfD);
    }

    // 2. Vocal Tract Formant Envelope F1-F4 morphing smoothly
    if (personaEnvPath && personaEnvFill) {
      var x0 = 170;
      var w = 280;
      var maxHz = 4600;
      var baseY = 176;
      var bws = [130, 175, 250, 340];
      var gains = [108, 92, 68 + st.presence * 5.5, 50 + st.presence * 6.5];
      var pts = [];

      for (var i = 0; i <= 70; i++) {
        var hz = (i / 70) * maxHz;
        var sum = 14;
        for (var k = 0; k < 4; k++) {
          var diff = (hz - st.peaks[k]) / bws[k];
          sum += gains[k] / (1 + diff * diff);
        }
        var x = x0 + (hz / maxHz) * w;
        var y = Math.max(28, baseY - sum * 0.92);
        pts.push(x.toFixed(1) + ',' + y.toFixed(1));
      }

      var lineD = 'M' + pts.join(' L');
      personaEnvPath.setAttribute('d', lineD);
      personaEnvFill.setAttribute('d', lineD + ' L450,178 L170,178 Z');

      for (var p = 0; p < 4; p++) {
        var px = x0 + (st.peaks[p] / maxHz) * w;
        var py = Math.max(32, baseY - (gains[p] + 18) * 0.92);
        if (pins[p].line) {
          pins[p].line.setAttribute('x1', px.toFixed(1));
          pins[p].line.setAttribute('x2', px.toFixed(1));
          pins[p].line.setAttribute('y1', py.toFixed(1));
        }
        if (pins[p].lbl) {
          pins[p].lbl.setAttribute('x', px.toFixed(1));
          pins[p].lbl.setAttribute('y', Math.max(24, py - 5).toFixed(1));
        }
      }
    }
  }

  function stepPersonaMorph() {
    var alpha = 0.18;
    var done = true;

    svgCurState.rd += (svgTargetState.rd - svgCurState.rd) * alpha;
    svgCurState.presence += (svgTargetState.presence - svgCurState.presence) * alpha;
    if (
      Math.abs(svgTargetState.rd - svgCurState.rd) > 0.001 ||
      Math.abs(svgTargetState.presence - svgCurState.presence) > 0.01
    ) {
      done = false;
    }

    for (var i = 0; i < 4; i++) {
      svgCurState.peaks[i] += (svgTargetState.peaks[i] - svgCurState.peaks[i]) * alpha;
      if (Math.abs(svgTargetState.peaks[i] - svgCurState.peaks[i]) > 1.2) {
        done = false;
      }
    }

    if (done) {
      svgCurState.rd = svgTargetState.rd;
      svgCurState.presence = svgTargetState.presence;
      svgCurState.peaks = svgTargetState.peaks.slice();
      renderPersonaSvg(svgCurState);
      svgMorphRaf = 0;
      return;
    }

    renderPersonaSvg(svgCurState);
    svgMorphRaf = requestAnimationFrame(stepPersonaMorph);
  }

  function applyPersona(voiceId, immediate) {
    var p = PERSONAS[voiceId];
    if (!p) return;
    curVoiceId = voiceId;

    if (personaTitle) personaTitle.textContent = p.title;
    if (personaIdEl) personaIdEl.textContent = p.id;
    var audVoiceBadge = document.getElementById('auditionVoiceBadge');
    if (audVoiceBadge) audVoiceBadge.textContent = 'voice: ' + p.id;
    if (personaDesc) personaDesc.textContent = p.desc;

    var avgVt = (p.formants[0] + p.formants[1] + p.formants[2] + p.formants[3]) / 4;
    if (meterF0Val) meterF0Val.textContent = p.f0Hz + ' Hz (' + p.f0Scale.toFixed(2) + '×)';
    if (meterF0Bar) meterF0Bar.style.transform = 'scaleX(' + ((p.f0Hz - 70) / 220).toFixed(3) + ')';

    if (meterVtVal) {
      meterVtVal.textContent =
        avgVt.toFixed(3) +
        '× [' +
        p.formants
          .map(function (v) {
            return v.toFixed(2);
          })
          .join(', ') +
        ']';
    }
    if (meterVtBar) {
      var vtNorm = (avgVt - 0.88) / 0.22;
      meterVtBar.style.transform = 'scaleX(' + Math.min(1, Math.max(0.15, vtNorm)).toFixed(3) + ')';
    }

    if (meterRdVal) {
      var sign = p.rdDelta >= 0 ? '+' : '';
      meterRdVal.textContent = p.rd.toFixed(3) + ' (Δ ' + sign + p.rdDelta.toFixed(3) + ')';
    }
    if (meterRdBar) {
      var rdBar = (p.rd - 0.78) / 0.28;
      meterRdBar.style.transform = 'scaleX(' + Math.min(1, Math.max(0.15, rdBar)).toFixed(3) + ')';
    }

    if (meterSpecVal) {
      var pSign = p.presenceDb >= 0 ? '+' : '';
      meterSpecVal.textContent =
        pSign + p.presenceDb.toFixed(2) + ' dB · Chest ' + p.chest.toFixed(2) + '×';
    }
    if (meterSpecBar) {
      var specNorm = (p.presenceDb + 1.4) / 2.9;
      meterSpecBar.style.transform =
        'scaleX(' + Math.min(1, Math.max(0.12, specNorm)).toFixed(3) + ')';
    }

    if (kvLarynx) kvLarynx.textContent = p.larynxPct.toFixed(1) + '%';
    if (kvHighF) kvHighF.textContent = p.highF.toFixed(3) + '×';
    if (personaLfTag) personaLfTag.textContent = 'Rd = ' + p.rd.toFixed(3) + ' · Modal';

    svgTargetState.rd = p.rd;
    svgTargetState.presence = p.presenceDb;
    svgTargetState.peaks = p.peakHz.slice();

    if (immediate || prefersReduced) {
      svgCurState.rd = p.rd;
      svgCurState.presence = p.presenceDb;
      svgCurState.peaks = p.peakHz.slice();
      renderPersonaSvg(svgCurState);
    } else if (!svgMorphRaf) {
      svgMorphRaf = requestAnimationFrame(stepPersonaMorph);
    }
  }

  initSegmented('personaControl', function (btn) {
    applyPersona(btn.getAttribute('data-voice') || 'female', false);
  });
  applyPersona('female', true);

  /* ============================================================
     6. LIVE WEBAUDIO AUDITION VIA DYNAMIC ESM.SH IMPORT
  ============================================================ */
  var auditionBtn = document.getElementById('auditionBtn');
  var auditionBtnText = document.getElementById('auditionBtnText');
  var auditionStatus = document.getElementById('auditionStatus');
  var sampleChips = Array.prototype.slice.call(document.querySelectorAll('.sample-chip'));
  var curSampleText = 'ba1 pa1';
  var curSampleLang = 'zh';
  var klattBrowserMod = null;
  var isAuditioning = false;

  sampleChips.forEach(function (chip) {
    chip.addEventListener('click', function () {
      curSampleText = chip.getAttribute('data-sample') || 'ba1 pa1';
      curSampleLang = chip.getAttribute('data-lang') || 'zh';
      sampleChips.forEach(function (c) {
        c.classList.toggle('is-active', c === chip);
      });
    });
  });

  if (auditionBtn) {
    auditionBtn.addEventListener('click', function () {
      if (isAuditioning) return;
      isAuditioning = true;
      auditionBtn.classList.add('is-playing');
      if (auditionBtnText) auditionBtnText.textContent = '合成播放中…';
      if (auditionStatus) {
        auditionStatus.className = 'audition-status';
        auditionStatus.textContent =
          '正在通过 esm.sh 加载 klatt-lf-synth/browser（音色：' + curVoiceId + '）…';
      }

      var loadPromise = klattBrowserMod
        ? Promise.resolve(klattBrowserMod)
        : import('https://esm.sh/klatt-lf-synth/browser')
            .catch(function () {
              return import('https://cdn.jsdelivr.net/npm/klatt-lf-synth/dist/browser.js/+esm');
            })
            .then(function (mod) {
              klattBrowserMod = mod;
              return mod;
            });

      loadPromise
        .then(function (mod) {
          if (!mod || typeof mod.synthesizeAsync !== 'function' || typeof mod.playPcm !== 'function') {
            throw new Error('模块接口不兼容');
          }
          return mod
            .synthesizeAsync(
              curSampleText,
              { lang: curSampleLang, voice: curVoiceId },
              { sampleRate: 24000 }
            )
            .then(function (res) {
              var dur =
                typeof res.duration === 'number'
                  ? res.duration
                  : res.pcm && res.sampleRate
                    ? res.pcm.length / res.sampleRate
                    : 0;
              var phoneCount =
                res.groundTruth && Array.isArray(res.groundTruth.phones)
                  ? res.groundTruth.phones.length
                  : 0;
              if (auditionStatus) {
                auditionStatus.className = 'audition-status is-ok';
                auditionStatus.textContent =
                  '播放中 · ' +
                  curVoiceId +
                  ' · ' +
                  res.sampleRate +
                  ' Hz · ' +
                  dur.toFixed(2) +
                  ' s（' +
                  phoneCount +
                  ' 音素区间）';
              }
              return mod.playPcm(res.pcm, res.sampleRate);
            });
        })
        .then(function () {
          if (auditionStatus) {
            auditionStatus.className = 'audition-status is-ok';
            auditionStatus.textContent = '试听完成 · 可切换任意音色或语料再次合成播放';
          }
        })
        .catch(function (err) {
          if (auditionStatus) {
            auditionStatus.className = 'audition-status is-error';
            var msg = err && err.message ? String(err.message) : '';
            auditionStatus.textContent = klattBrowserMod
              ? '合成或播放失败：' + (msg || '请检查浏览器音频权限')
              : '无法加载 CDN（esm.sh / jsDelivr）：' +
                (msg || '请检查网络或本地执行 npm install klatt-lf-synth');
          }
        })
        .finally(function () {
          isAuditioning = false;
          auditionBtn.classList.remove('is-playing');
          if (auditionBtnText) auditionBtnText.textContent = '在线试听 (esm.sh)';
        });
    });
  }

  /* ============================================================
     7. CODE WORKBENCH TABS, LIGHTWEIGHT HIGHLIGHT & COPY BUTTONS
  ============================================================ */
  function highlightCodeBlocks() {
    var tokenRe =
      /(\/\/[^\n]*|'(?:\\.|[^'\\])*'|`(?:\\.|[^`\\])*`|\b(?:import|from|await|const|let|return|true|false|null)\b|\b\d+(?:\.\d+)?\b)/g;
    function esc(s) {
      return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
    }
    document.querySelectorAll('.code-panel code').forEach(function (codeEl) {
      var raw = codeEl.textContent || '';
      var out = '';
      var last = 0;
      raw.replace(tokenRe, function (match, _g, offset) {
        out += esc(raw.slice(last, offset));
        var cls = 'tok-num';
        if (match.slice(0, 2) === '//') cls = 'tok-cm';
        else if (match[0] === "'" || match[0] === '`') cls = 'tok-str';
        else if (/^[a-z]/.test(match)) cls = 'tok-kw';
        out += '<span class="' + cls + '">' + esc(match) + '</span>';
        last = offset + match.length;
        return match;
      });
      out += esc(raw.slice(last));
      codeEl.innerHTML = out;
    });
  }
  highlightCodeBlocks();

  function bindCodeTabs(tabsId, panelsId) {
    var panelsWrap = document.getElementById(panelsId);
    if (!panelsWrap) return;
    var panels = Array.prototype.slice.call(panelsWrap.querySelectorAll('.code-panel'));
    initSegmented(tabsId, function (btn) {
      var target = btn.getAttribute('data-panel');
      panels.forEach(function (p) {
        p.classList.toggle('is-active', p.getAttribute('data-panel') === target);
      });
    });
  }

  bindCodeTabs('ipaCodeTabs', 'ipaCodePanels');
  bindCodeTabs('klattCodeTabs', 'klattCodePanels');

  function copyTextWithFeedback(text, btn, defaultLabel) {
    if (!text) return;
    function markCopied() {
      btn.classList.add('is-copied');
      btn.textContent = '✓ 已复制';
      clearTimeout(btn._copyTimer);
      btn._copyTimer = setTimeout(function () {
        btn.classList.remove('is-copied');
        btn.textContent = defaultLabel;
      }, 1600);
    }

    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(text).then(markCopied, function () {
        fallbackCopy(text, markCopied);
      });
    } else {
      fallbackCopy(text, markCopied);
    }
  }

  function fallbackCopy(text, cb) {
    var ta = document.createElement('textarea');
    ta.value = text;
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.select();
    try {
      document.execCommand('copy');
      cb();
    } catch (e) {
      // ignore
    }
    document.body.removeChild(ta);
  }

  document.querySelectorAll('.install-copy').forEach(function (btn) {
    btn.addEventListener('click', function () {
      copyTextWithFeedback(btn.getAttribute('data-copy') || '', btn, '复制');
    });
  });

  document.querySelectorAll('.code-copy-btn').forEach(function (btn) {
    btn.addEventListener('click', function () {
      var targetId = btn.getAttribute('data-copy-target');
      var container = targetId ? document.getElementById(targetId) : null;
      var activePanel = container ? container.querySelector('.code-panel.is-active') : null;
      var codeText = activePanel ? activePanel.textContent || '' : '';
      copyTextWithFeedback(codeText.trim(), btn, '复制');
    });
  });

  /* ============================================================
     8. FAQ SMOOTH ACCORDION
  ============================================================ */
  document.querySelectorAll('.faq-trigger').forEach(function (trigger) {
    trigger.addEventListener('click', function () {
      var item = trigger.closest('.faq-item');
      if (!item) return;
      var willOpen = !item.classList.contains('is-open');
      item.classList.toggle('is-open', willOpen);
      trigger.setAttribute('aria-expanded', willOpen ? 'true' : 'false');
    });
  });
})();
