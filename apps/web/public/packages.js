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
     1. SCROLL REVEAL & GPU PROGRESS BAR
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
      { threshold: 0.08, rootMargin: '0px 0px -16px 0px' }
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
  var scrollRafPending = false;
  function updateScrollBar() {
    scrollRafPending = false;
    if (!scrollBar) return;
    var scrollTop = window.scrollY || document.documentElement.scrollTop || 0;
    var maxScroll = Math.max(1, document.documentElement.scrollHeight - window.innerHeight);
    var ratio = Math.min(1, Math.max(0, scrollTop / maxScroll));
    scrollBar.style.transform = 'scaleX(' + ratio.toFixed(4) + ')';
  }
  window.addEventListener(
    'scroll',
    function () {
      if (!scrollRafPending) {
        scrollRafPending = true;
        requestAnimationFrame(updateScrollBar);
      }
    },
    { passive: true }
  );
  updateScrollBar();

  /* ============================================================
     2. CALIPER-STRETCH SEGMENTED CONTROLS & SCROLL FADE
  ============================================================ */
  var segmentedInstances = [];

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
      overlay.style.clipPath =
        'inset(2px ' + rightInset.toFixed(1) + 'px 2px ' + l.toFixed(1) + 'px)';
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
      curL += (targetL - curL) * (dirRight ? rateTrail : rateLead);
      curR += (targetR - curR) * (dirRight ? rateLead : rateTrail);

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
      var btn = activeBtn || wrap.querySelector('.seg-btn.is-active') || buttons[0];
      if (!btn) return;
      var totalW = wrap.clientWidth || 0;
      if (totalW <= 0) return;
      var nextL = btn.offsetLeft;
      var nextR = nextL + btn.offsetWidth;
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
      buttons.forEach(function (b, idx) {
        var isCur = b === btn;
        b.classList.toggle('is-active', isCur);
        if (b.getAttribute('role') === 'tab') {
          b.setAttribute('aria-selected', isCur ? 'true' : 'false');
        }
        if (overlayLabels[idx]) overlayLabels[idx].textContent = b.textContent;
      });
      measureActive(btn, Boolean(immediate));
      if (!immediate && btn && typeof btn.scrollIntoView === 'function') {
        var scroller = wrap.closest('.code-tabs-scroll, .seg-scroll-wrap, .voice-bar-scroll');
        if (scroller && scroller.scrollWidth > scroller.clientWidth + 2) {
          btn.scrollIntoView({
            behavior: prefersReduced ? 'auto' : 'smooth',
            inline: 'nearest',
            block: 'nearest'
          });
        }
      }
      if (emit && onChange) onChange(btn);
    }

    buttons.forEach(function (btn) {
      btn.addEventListener('click', function () {
        activate(btn, true, false);
      });
    });

    measureActive(null, true);
    if (document.fonts && document.fonts.ready) {
      document.fonts.ready.then(function () {
        measureActive(null, true);
      });
    }
    window.addEventListener(
      'resize',
      function () {
        measureActive(null, true);
      },
      { passive: true }
    );

    var inst = { activate: activate, measure: measureActive };
    segmentedInstances.push(inst);
    return inst;
  }

  function syncScrollFades() {
    document
      .querySelectorAll('.code-tabs-scroll, .seg-scroll-wrap, .voice-bar-scroll')
      .forEach(function (el) {
        var canRight = el.scrollWidth - el.clientWidth - el.scrollLeft > 4;
        el.classList.toggle('is-scrollable', canRight);
      });
  }

  document
    .querySelectorAll('.code-tabs-scroll, .seg-scroll-wrap, .voice-bar-scroll')
    .forEach(function (el) {
      el.addEventListener('scroll', syncScrollFades, { passive: true });
    });
  window.addEventListener('resize', syncScrollFades, { passive: true });
  if (document.fonts && document.fonts.ready) {
    document.fonts.ready.then(syncScrollFades);
  }
  syncScrollFades();

  document.querySelectorAll('.tech-drawer').forEach(function (details) {
    details.addEventListener('toggle', function () {
      if (details.open) {
        requestAnimationFrame(function () {
          segmentedInstances.forEach(function (inst) {
            inst.measure(null, true);
          });
          syncScrollFades();
        });
      }
    });
  });

  /* ============================================================
     2.5 HERO SWISS ACOUSTIC-TO-IPA LIVE SPECIMEN ANIMATION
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
      var x = 8 + t * 454;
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
     3. DUAL-CDN ESM MODULE LOADERS (esm.sh + jsDelivr FALLBACK)
  ============================================================ */
  var mandarinIpaPromise = null;
  function loadMandarinIpaModule() {
    if (!mandarinIpaPromise) {
      mandarinIpaPromise = import('https://esm.sh/mandarin-ipa?deps=pinyin-pro@3')
        .catch(function () {
          return import('https://cdn.jsdelivr.net/npm/mandarin-ipa/+esm');
        })
        .catch(function (err) {
          mandarinIpaPromise = null;
          throw err;
        });
    }
    return mandarinIpaPromise;
  }

  var klattBrowserPromise = null;
  function loadKlattBrowserModule() {
    if (!klattBrowserPromise) {
      klattBrowserPromise = import('https://esm.sh/klatt-lf-synth/browser')
        .catch(function () {
          return import('https://cdn.jsdelivr.net/npm/klatt-lf-synth/browser/+esm');
        })
        .catch(function (err) {
          klattBrowserPromise = null;
          throw err;
        });
    }
    return klattBrowserPromise;
  }

  /* ============================================================
     4. MODULE 01 — MANDARIN-IPA FREE-INPUT LIVE PLAYGROUND
  ============================================================ */
  function escHtml(s) {
    return String(s)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;');
  }

  var OFFLINE_IPA_PRESETS = {
    '一点儿花儿': {
      pinyin: 'yì diǎnr huār',
      ipa: {
        sinological: { base: 'i˥˩ tia˞˨˩˦ xua˞˥˥', ext: 'i˥˩ tia˞˨˩ xua˞˥˥' },
        broad: { base: 'i˥˩ tia˞˨˩˦ xua˞˥˥', ext: 'i˥˩ tia˞˨˩ xua˞˥˥' },
        strict: { base: 'i˥˩ tia˞˨˩˦ xua˞˥˥', ext: 'i˥˩ tia˞˨˩ xua˞˥˥' }
      },
      syllables: function (_school, ext) {
        return [
          { ch: '一', py: 'yì', ipa: 'i˥˩', cls: 'has-rule', noteCls: 'is-amber', note: '「一」变去声 51' },
          { ch: '点儿', py: 'diǎnr', ipa: ext ? 'tia˞˨˩' : 'tia˞˨˩˦', cls: 'is-erhua', noteCls: 'is-red', note: ext ? '儿化 + 半三声 ˨˩' : '词法儿化合并' },
          { ch: '花儿', py: 'huār', ipa: 'xua˞˥˥', cls: 'is-erhua', noteCls: 'is-red', note: '词法儿化合并' }
        ];
      }
    },
    '展览馆': {
      pinyin: 'zhán lán guǎn',
      ipa: {
        sinological: { base: 'ʈʂan˧˥ lan˧˥ kuan˨˩˦', ext: 'ʈʂan˧˥ lan˧˥ kuan˨˩˦' },
        broad: { base: 'tʂan˧˥ lan˧˥ kuan˨˩˦', ext: 'tʂan˧˥ lan˧˥ kuan˨˩˦' },
        strict: { base: 'ʈ͡ʂan˧˥ lan˧˥ kuan˨˩˦', ext: 'ʈ͡ʂan˧˥ lan˧˥ kuan˨˩˦' }
      },
      syllables: function (school) {
        var init = school === 'sinological' ? 'ʈʂan˧˥' : school === 'broad' ? 'tʂan˧˥' : 'ʈ͡ʂan˧˥';
        return [
          { ch: '展', py: 'zhán', ipa: init, cls: 'has-rule', noteCls: 'is-amber', note: 'T3 2+1 → 阳平 35' },
          { ch: '览', py: 'lán', ipa: 'lan˧˥', cls: 'has-rule', noteCls: 'is-amber', note: 'T3 2+1 → 阳平 35' },
          { ch: '馆', py: 'guǎn', ipa: 'kuan˨˩˦', cls: '', noteCls: '', note: '句末保上声 214' }
        ];
      }
    },
    '纸老虎': {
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
        return [
          { ch: '纸', py: 'zhǐ', ipa: zhi, cls: 'has-rule', noteCls: 'is-amber', note: ext ? '1+2 保上 + 半三声' : 'T3 1+2 词界保上' },
          { ch: '老', py: 'láo', ipa: school === 'strict' ? 'lɑʊ˧˥' : 'lau˧˥', cls: 'has-rule', noteCls: 'is-amber', note: '变阳平 35' },
          { ch: '虎', py: 'hǔ', ipa: 'xu˨˩˦', cls: '', noteCls: '', note: '句末保上声 214' }
        ];
      }
    },
    '看不见': {
      pinyin: 'kàn bu jiàn',
      ipa: {
        sinological: { base: 'kʰan˥˩ pu tɕiɛn˥˩', ext: 'kʰan˥˩ bu tɕiɛn˥˩' },
        broad: { base: 'kʰan˥˩ pu tɕian˥˩', ext: 'kʰan˥˩ bu tɕian˥˩' },
        strict: { base: 'kʰan˥˩ pu t͡ɕiɛn˥˩', ext: 'kʰan˥˩ bu t͡ɕiɛn˥˩' }
      },
      syllables: function (school, ext) {
        var jian = school === 'sinological' ? 'tɕiɛn˥˩' : school === 'broad' ? 'tɕian˥˩' : 't͡ɕiɛn˥˩';
        return [
          { ch: '看', py: 'kàn', ipa: 'kʰan˥˩', cls: '', noteCls: '', note: '去声 51' },
          { ch: '不', py: 'bu', ipa: ext ? 'bu' : 'pu', cls: 'is-neutral', noteCls: 'is-blue', note: ext ? '轻声 + 塞音浊化 [b]' : '潜在补语轻声' },
          { ch: '见', py: 'jiàn', ipa: jian, cls: '', noteCls: '', note: '去声 51' }
        ];
      }
    },
    '儿童与花儿': {
      pinyin: 'ér tóng yǔ huār',
      ipa: {
        sinological: { base: 'ɚ˧˥ tʰuŋ˧˥ y˨˩˦ xua˞˥˥', ext: 'ɚ˧˥ tʰuŋ˧˥ y˨˩ xua˞˥˥' },
        broad: { base: 'ɚ˧˥ tʰuŋ˧˥ y˨˩˦ xua˞˥˥', ext: 'ɚ˧˥ tʰuŋ˧˥ y˨˩ xua˞˥˥' },
        strict: { base: 'ɑɻ˧˥ tʰʊŋ˧˥ y˨˩˦ xua˞˥˥', ext: 'ɑɻ˧˥ tʰʊŋ˧˥ y˨˩ xua˞˥˥' }
      },
      syllables: function (school, ext) {
        return [
          { ch: '儿', py: 'ér', ipa: school === 'strict' ? 'ɑɻ˧˥' : 'ɚ˧˥', cls: '', noteCls: '', note: '非儿化词根保留' },
          { ch: '童', py: 'tóng', ipa: school === 'strict' ? 'tʰʊŋ˧˥' : 'tʰuŋ˧˥', cls: '', noteCls: '', note: '阳平 35' },
          { ch: '与', py: 'yǔ', ipa: ext ? 'y˨˩' : 'y˨˩˦', cls: ext ? 'has-rule' : '', noteCls: ext ? 'is-amber' : '', note: ext ? '半三声 ˨˩' : '上声 214' },
          { ch: '花儿', py: 'huār', ipa: 'xua˞˥˥', cls: 'is-erhua', noteCls: 'is-red', note: '词法儿化合并' }
        ];
      }
    }
  };

  var curSchool = 'sinological';
  var curExtra = false;
  var ipaReqSeq = 0;
  var ipaDebounceTimer = 0;

  var ipaInput = document.getElementById('ipaInput');
  var ipaClearBtn = document.getElementById('ipaClearBtn');
  var ipaStage = document.getElementById('ipaStage');
  var ipaPinyin = document.getElementById('ipaPinyin');
  var ipaOutput = document.getElementById('ipaOutput');
  var ipaSyllableGrid = document.getElementById('ipaSyllableGrid');
  var ipaCopyBtn = document.getElementById('ipaCopyBtn');
  var ipaExtraToggle = document.getElementById('ipaExtraToggle');
  var ipaEngineBadge = document.getElementById('ipaEngineBadge');
  var ipaPresetBtns = Array.prototype.slice.call(document.querySelectorAll('[data-ipa-preset]'));

  function setIpaBadge(text, cls) {
    if (!ipaEngineBadge) return;
    ipaEngineBadge.textContent = text;
    ipaEngineBadge.className = 'engine-badge' + (cls ? ' ' + cls : '');
  }

  function renderSyllableCards(cards) {
    if (!ipaSyllableGrid) return;
    if (!cards || !cards.length) {
      ipaSyllableGrid.innerHTML = '';
      return;
    }
    ipaSyllableGrid.innerHTML = cards
      .map(function (s) {
        return (
          '<div class="syllable-card ' +
          (s.cls || '') +
          '"><div class="syl-top"><span class="syl-char">' +
          escHtml(s.ch) +
          '</span><span class="syl-py">' +
          escHtml(s.py) +
          '</span></div><div class="syl-ipa">' +
          escHtml(s.ipa) +
          '</div>' +
          (s.note
            ? '<div class="syl-note ' + (s.noteCls || '') + '">' + escHtml(s.note) + '</div>'
            : '') +
          '</div>'
        );
      })
      .join('');
  }

  function mapLiveSyllables(units) {
    var toneNames = ['轻声', '阴平 55', '阳平 35', '上声 214', '去声 51'];
    return (units || [])
      .filter(function (u) {
        return u && u.kind !== 'punctuation';
      })
      .slice(0, 24)
      .map(function (u) {
        var cls = '';
        var noteCls = '';
        var note = '';
        if (u.isErhua) {
          cls = 'is-erhua';
          noteCls = 'is-red';
          note = '儿化音节';
        } else if (u.tone === 0) {
          cls = 'is-neutral';
          noteCls = 'is-blue';
          note = curExtra ? '轻声（浊化开启）' : '轻声';
        } else if (u.isHalfThird) {
          cls = 'has-rule';
          noteCls = 'is-amber';
          note = '半三声 21';
        } else if (typeof u.tone === 'number' && toneNames[u.tone]) {
          note = toneNames[u.tone];
        } else if (u.kind === 'silence') {
          note = '静默标签';
        }
        return {
          ch: u.sourceText || u.pinyin || '·',
          py: u.pinyin || '',
          ipa: u.ipa || '—',
          cls: cls,
          noteCls: noteCls,
          note: note
        };
      });
  }

  function syncIpaPresetHighlight(val) {
    var trimmed = val.trim();
    ipaPresetBtns.forEach(function (b) {
      b.classList.toggle('is-active', b.getAttribute('data-ipa-preset') === trimmed);
    });
  }

  function runIpaConversion(immediate) {
    var raw = ipaInput ? ipaInput.value.trim() : '';
    syncIpaPresetHighlight(raw);
    ipaReqSeq += 1;
    var reqId = ipaReqSeq;

    if (!raw) {
      if (ipaPinyin) ipaPinyin.textContent = '请输入普通话汉字或带调拼音';
      if (ipaOutput) ipaOutput.textContent = '—';
      renderSyllableCards([]);
      setIpaBadge('待输入', '');
      return;
    }

    var preset = OFFLINE_IPA_PRESETS[raw];
    if (preset) {
      if (ipaPinyin) ipaPinyin.textContent = preset.pinyin;
      if (ipaOutput) ipaOutput.textContent = preset.ipa[curSchool][curExtra ? 'ext' : 'base'];
      renderSyllableCards(preset.syllables(curSchool, curExtra));
      setIpaBadge('离线即时', '');
      return;
    }

    clearTimeout(ipaDebounceTimer);
    var delay = immediate ? 0 : 240;
    setIpaBadge('实时转写中…', 'is-live');

    ipaDebounceTimer = setTimeout(function () {
      if (ipaStage && !prefersReduced) ipaStage.classList.add('is-switching');
      loadMandarinIpaModule()
        .then(function (mod) {
          if (reqId !== ipaReqSeq) return null;
          if (!mod || typeof mod.convertMandarinText !== 'function') {
            throw new Error('mandarin-ipa API 不可用');
          }
          return mod.convertMandarinText(raw, {
            ipaPreset: curSchool,
            sandhi: { halfThirdTone: curExtra },
            neutralTone: { voicingInNeutral: curExtra }
          });
        })
        .then(function (res) {
          if (!res || reqId !== ipaReqSeq) return;
          if (ipaPinyin) ipaPinyin.textContent = res.pinyinText || raw;
          if (ipaOutput) ipaOutput.textContent = res.ipaText || '—';
          renderSyllableCards(mapLiveSyllables(res.syllables));
          setIpaBadge('实时引擎 · 已转写', 'is-ok');
        })
        .catch(function () {
          if (reqId !== ipaReqSeq) return;
          setIpaBadge('离线受限 · 请试快捷例词', 'is-warn');
        })
        .finally(function () {
          if (ipaStage) ipaStage.classList.remove('is-switching');
        });
    }, delay);
  }

  initSegmented('ipaSchoolControl', function (btn) {
    curSchool = btn.getAttribute('data-school') || 'sinological';
    runIpaConversion(true);
  });

  if (ipaExtraToggle) {
    ipaExtraToggle.addEventListener('click', function () {
      curExtra = !curExtra;
      ipaExtraToggle.setAttribute('aria-pressed', curExtra ? 'true' : 'false');
      runIpaConversion(true);
    });
  }

  if (ipaInput) {
    ipaInput.addEventListener('input', function () {
      runIpaConversion(false);
    });
  }

  if (ipaClearBtn && ipaInput) {
    ipaClearBtn.addEventListener('click', function () {
      ipaInput.value = '';
      ipaInput.focus();
      runIpaConversion(true);
    });
  }

  ipaPresetBtns.forEach(function (btn) {
    btn.addEventListener('click', function () {
      if (!ipaInput) return;
      ipaInput.value = btn.getAttribute('data-ipa-preset') || '';
      runIpaConversion(true);
    });
  });

  if (ipaCopyBtn) {
    ipaCopyBtn.addEventListener('click', function () {
      copyTextWithFeedback(ipaOutput ? ipaOutput.textContent : '', ipaCopyBtn, '复制 IPA');
    });
  }

  /* ============================================================
     5. MODULE 02 — KLATT-LF-SYNTH 6-VOICE MONITOR & LIVE STUDIO
  ============================================================ */
  var PERSONAS = {
    female: {
      id: 'female',
      title: '标准女声 · 默认基准',
      desc: '中高女声基准频段（232 Hz），1.00× 默认声道比例与平直高频增益（0 dB），保留典型的参数化共振峰听感。',
      f0Hz: 232,
      vtAvg: 1.0,
      rd: 0.96,
      presenceDb: 0.0,
      peakHz: [820, 1340, 2750, 3850]
    },
    female_warm: {
      id: 'female_warm',
      title: '温润女声 · 偏低音区',
      desc: '较低女声基频（205 Hz）配略长声道缩放（0.95×）与偏大 Rd（1.025），高频衰减约 1 dB，频谱更柔和。',
      f0Hz: 205,
      vtAvg: 0.946,
      rd: 1.025,
      presenceDb: -0.95,
      peakHz: [780, 1246, 2618, 3650]
    },
    female_bright: {
      id: 'female_bright',
      title: '清亮女声 · 偏高音区',
      desc: '较高女声基频（262 Hz）配较短声道缩放（1.06×）与较小 Rd（0.928），高频提升 +1.15 dB，明亮度更高。',
      f0Hz: 262,
      vtAvg: 1.061,
      rd: 0.928,
      presenceDb: 1.15,
      peakHz: [869, 1436, 2901, 4073]
    },
    male: {
      id: 'male',
      title: '标准男声 · 男中音基准',
      desc: '男中音基准频段（136 Hz），1.00× 默认声道比例与平直高频响应（0 dB），适合作为男声合成参照。',
      f0Hz: 136,
      vtAvg: 1.0,
      rd: 0.9,
      presenceDb: 0.0,
      peakHz: [710, 1150, 2450, 3420]
    },
    male_bright: {
      id: 'male_bright',
      title: '清亮男声 · 男高音区',
      desc: '男高音基频（159 Hz）配略短声道缩放（1.05×）与较低 Rd（0.872），高频提升 +1.15 dB，轮廓更靠前。',
      f0Hz: 159,
      vtAvg: 1.053,
      rd: 0.872,
      presenceDb: 1.15,
      peakHz: [754, 1217, 2568, 3574]
    },
    male_deep: {
      id: 'male_deep',
      title: '浑厚男声 · 男低音区',
      desc: '较低男声基频（113 Hz）配较长声道缩放（0.94×）与较低 Rd（0.845），共振峰整体下移并保留 +0.45 dB 中高频清晰度。',
      f0Hz: 113,
      vtAvg: 0.935,
      rd: 0.845,
      presenceDb: 0.45,
      peakHz: [659, 1088, 2278, 3201]
    }
  };

  var curVoiceId = 'female';
  var personaTitle = document.getElementById('personaTitle');
  var personaIdEl = document.getElementById('personaId');
  var personaDesc = document.getElementById('personaDesc');
  var kvF0 = document.getElementById('kvF0');
  var kvVt = document.getElementById('kvVt');
  var kvRd = document.getElementById('kvRd');
  var personaLfPath = document.getElementById('personaLfPath');
  var personaEnvPath = document.getElementById('personaEnvPath');
  var personaEnvFill = document.getElementById('personaEnvFill');
  var pins = [1, 2, 3, 4].map(function (i) {
    return {
      line: document.getElementById('pinF' + i),
      lbl: document.getElementById('lblF' + i)
    };
  });

  var svgCur = { rd: 0.96, presence: 0, peaks: PERSONAS.female.peakHz.slice() };
  var svgTarget = { rd: 0.96, presence: 0, peaks: PERSONAS.female.peakHz.slice() };
  var svgMorphRaf = 0;

  function renderMonitorSvg(st) {
    if (personaLfPath) {
      var rdNorm = (st.rd - 0.82) / 0.24;
      var openY = 36 - (1 - rdNorm) * 8;
      var negY = 95 - rdNorm * 11;
      var kneeX = 104 + rdNorm * 12;
      personaLfPath.setAttribute(
        'd',
        'M12,64 C34,' +
          openY.toFixed(1) +
          ' 68,' +
          (openY - 3).toFixed(1) +
          ' 88,64 L96,' +
          negY.toFixed(1) +
          ' C' +
          kneeX.toFixed(1) +
          ',' +
          (72 + rdNorm * 6).toFixed(1) +
          ' 118,65 136,64'
      );
    }

    if (personaEnvPath && personaEnvFill) {
      var x0 = 156;
      var w = 298;
      var maxHz = 4600;
      var baseY = 101;
      var bws = [130, 175, 250, 340];
      var gains = [62, 53, 39 + st.presence * 3.4, 29 + st.presence * 3.8];
      var pts = [];

      for (var i = 0; i <= 64; i++) {
        var hz = (i / 64) * maxHz;
        var sum = 8;
        for (var k = 0; k < 4; k++) {
          var diff = (hz - st.peaks[k]) / bws[k];
          sum += gains[k] / (1 + diff * diff);
        }
        var x = x0 + (hz / maxHz) * w;
        var y = Math.max(20, baseY - sum * 0.92);
        pts.push(x.toFixed(1) + ',' + y.toFixed(1));
      }

      var lineD = 'M' + pts.join(' L');
      personaEnvPath.setAttribute('d', lineD);
      personaEnvFill.setAttribute('d', lineD + ' L454,102 L156,102 Z');

      for (var p = 0; p < 4; p++) {
        var px = x0 + (st.peaks[p] / maxHz) * w;
        var py = Math.max(22, baseY - (gains[p] + 10) * 0.92);
        if (pins[p].line) {
          pins[p].line.setAttribute('x1', px.toFixed(1));
          pins[p].line.setAttribute('x2', px.toFixed(1));
          pins[p].line.setAttribute('y1', py.toFixed(1));
        }
        if (pins[p].lbl) {
          pins[p].lbl.setAttribute('x', px.toFixed(1));
          pins[p].lbl.setAttribute('y', Math.max(19, py - 3).toFixed(1));
        }
      }
    }
  }

  function stepMonitorMorph() {
    var alpha = 0.2;
    var done = true;
    svgCur.rd += (svgTarget.rd - svgCur.rd) * alpha;
    svgCur.presence += (svgTarget.presence - svgCur.presence) * alpha;
    if (
      Math.abs(svgTarget.rd - svgCur.rd) > 0.001 ||
      Math.abs(svgTarget.presence - svgCur.presence) > 0.01
    ) {
      done = false;
    }
    for (var i = 0; i < 4; i++) {
      svgCur.peaks[i] += (svgTarget.peaks[i] - svgCur.peaks[i]) * alpha;
      if (Math.abs(svgTarget.peaks[i] - svgCur.peaks[i]) > 1.2) done = false;
    }
    if (done) {
      svgCur.rd = svgTarget.rd;
      svgCur.presence = svgTarget.presence;
      svgCur.peaks = svgTarget.peaks.slice();
      renderMonitorSvg(svgCur);
      svgMorphRaf = 0;
      return;
    }
    renderMonitorSvg(svgCur);
    svgMorphRaf = requestAnimationFrame(stepMonitorMorph);
  }

  function applyPersona(voiceId, immediate) {
    var p = PERSONAS[voiceId];
    if (!p) return;
    curVoiceId = voiceId;
    if (personaTitle) personaTitle.textContent = p.title;
    if (personaIdEl) personaIdEl.textContent = p.id;
    if (personaDesc) personaDesc.textContent = p.desc;
    if (kvF0) kvF0.textContent = p.f0Hz + ' Hz';
    if (kvVt) kvVt.textContent = p.vtAvg.toFixed(2) + '×';
    if (kvRd) kvRd.textContent = p.rd.toFixed(3);

    svgTarget.rd = p.rd;
    svgTarget.presence = p.presenceDb;
    svgTarget.peaks = p.peakHz.slice();

    if (immediate || prefersReduced) {
      svgCur.rd = p.rd;
      svgCur.presence = p.presenceDb;
      svgCur.peaks = p.peakHz.slice();
      renderMonitorSvg(svgCur);
    } else if (!svgMorphRaf) {
      svgMorphRaf = requestAnimationFrame(stepMonitorMorph);
    }
  }

  initSegmented('personaControl', function (btn) {
    applyPersona(btn.getAttribute('data-voice') || 'female', false);
  });
  applyPersona('female', true);

  /* Mode Switcher: Speech vs Singing */
  var speechPanel = document.getElementById('speechPanel');
  var singingPanel = document.getElementById('singingPanel');
  initSegmented('synthModeControl', function (btn) {
    var mode = btn.getAttribute('data-mode') || 'speech';
    if (speechPanel) speechPanel.classList.toggle('is-active', mode === 'speech');
    if (singingPanel) singingPanel.classList.toggle('is-active', mode === 'singing');
  });

  /* Zero-Dependency 16-bit PCM RIFF WAV Encoder */
  function encodeMonoWav16(pcm, sampleRate) {
    var len = pcm.length;
    var buf = new ArrayBuffer(44 + len * 2);
    var view = new DataView(buf);
    function writeStr(off, str) {
      for (var i = 0; i < str.length; i++) view.setUint8(off + i, str.charCodeAt(i));
    }
    writeStr(0, 'RIFF');
    view.setUint32(4, 36 + len * 2, true);
    writeStr(8, 'WAVE');
    writeStr(12, 'fmt ');
    view.setUint32(16, 16, true);
    view.setUint16(20, 1, true);
    view.setUint16(22, 1, true);
    view.setUint32(24, sampleRate, true);
    view.setUint32(28, sampleRate * 2, true);
    view.setUint16(32, 2, true);
    view.setUint16(34, 16, true);
    writeStr(36, 'data');
    view.setUint32(40, len * 2, true);
    for (var j = 0; j < len; j++) {
      var s = Math.max(-1, Math.min(1, pcm[j]));
      view.setInt16(44 + j * 2, s < 0 ? s * 0x8000 : s * 0x7fff, true);
    }
    return new Blob([buf], { type: 'audio/wav' });
  }

  function triggerWavDownload(audioObj, filename) {
    if (!audioObj || !audioObj.pcm || !audioObj.pcm.length) return;
    var blob = encodeMonoWav16(audioObj.pcm, audioObj.sampleRate || 24000);
    var url = URL.createObjectURL(blob);
    var a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    setTimeout(function () {
      URL.revokeObjectURL(url);
    }, 1000);
  }

  /* Speech Transport */
  var speechInput = document.getElementById('speechInput');
  var speechClearBtn = document.getElementById('speechClearBtn');
  var speechLangEl = document.getElementById('speechLang');
  var speechLangTrigger = speechLangEl ? speechLangEl.querySelector('.cselect-trigger') : null;
  var speechLangMenu = speechLangEl ? speechLangEl.querySelector('.cselect-menu') : null;
  var speechLangCode = document.getElementById('speechLangCode');
  var speechLangLabel = document.getElementById('speechLangLabel');
  var speechLangOptions = speechLangMenu
    ? Array.prototype.slice.call(speechLangMenu.querySelectorAll('.cselect-option'))
    : [];
  var curSpeechLang = 'auto';
  var activeSpeechLangIdx = 0;

  // Ensure every option has a stable id for aria-activedescendant
  speechLangOptions.forEach(function (opt, idx) {
    if (!opt.id) {
      opt.id = 'speechLangOpt-' + (opt.getAttribute('data-value') || idx);
    }
  });

  // Portal dropdown menu to document.body to prevent clipping by overflow:hidden ancestors
  if (speechLangMenu && speechLangMenu.parentNode !== document.body) {
    document.body.appendChild(speechLangMenu);
  }

  function syncSpeechLangActiveDescendant(idx) {
    if (!speechLangTrigger || !speechLangEl || !speechLangEl.classList.contains('is-open')) {
      return;
    }
    var opt = speechLangOptions[idx];
    if (opt && opt.id) {
      activeSpeechLangIdx = idx;
      speechLangTrigger.setAttribute('aria-activedescendant', opt.id);
    }
  }

  function setSpeechLang(val) {
    var target = val || 'auto';
    var matchedIdx = speechLangOptions.findIndex(function (opt) {
      return opt.getAttribute('data-value') === target;
    });
    if (matchedIdx < 0) matchedIdx = 0;
    var matched = speechLangOptions[matchedIdx];
    if (!matched) {
      curSpeechLang = target;
      return;
    }
    curSpeechLang = matched.getAttribute('data-value') || 'auto';
    activeSpeechLangIdx = matchedIdx;
    if (speechLangEl) speechLangEl.setAttribute('data-value', curSpeechLang);
    if (speechLangCode) {
      speechLangCode.textContent = matched.getAttribute('data-code') || curSpeechLang.toUpperCase();
    }
    var optLabelEl = matched.querySelector('.cselect-opt-label');
    if (speechLangLabel && optLabelEl) speechLangLabel.textContent = optLabelEl.textContent || '';
    speechLangOptions.forEach(function (opt) {
      var active = opt === matched;
      opt.classList.toggle('is-selected', active);
      opt.setAttribute('aria-selected', active ? 'true' : 'false');
    });
    syncSpeechLangActiveDescendant(matchedIdx);
  }

  function positionSpeechLangMenu() {
    if (!speechLangTrigger || !speechLangMenu) return;
    var rect = speechLangTrigger.getBoundingClientRect();
    var vw = window.innerWidth || document.documentElement.clientWidth || 360;
    var vh = window.innerHeight || document.documentElement.clientHeight || 640;
    var menuW = Math.min(Math.max(rect.width, 176), vw - 16);
    speechLangMenu.style.width = menuW.toFixed(1) + 'px';
    var menuH = speechLangMenu.offsetHeight || 168;
    var spaceBelow = vh - rect.bottom;
    var spaceAbove = rect.top;
    var flipUp = spaceBelow < menuH + 10 && spaceAbove > menuH + 10;
    var top = flipUp ? Math.max(8, rect.top - menuH - 4) : Math.min(vh - menuH - 8, rect.bottom + 4);
    var left = Math.max(8, Math.min(rect.right - menuW, vw - menuW - 8));
    speechLangMenu.classList.toggle('is-up', flipUp);
    speechLangMenu.style.top = top.toFixed(1) + 'px';
    speechLangMenu.style.left = left.toFixed(1) + 'px';
  }

  function openSpeechLangMenu() {
    if (!speechLangEl || !speechLangMenu) return;
    positionSpeechLangMenu();
    speechLangEl.classList.add('is-open');
    speechLangMenu.classList.add('is-open');
    var selectedIdx = speechLangOptions.findIndex(function (opt) {
      return opt.getAttribute('data-value') === curSpeechLang;
    });
    if (selectedIdx < 0) selectedIdx = 0;
    activeSpeechLangIdx = selectedIdx;
    if (speechLangTrigger) {
      speechLangTrigger.setAttribute('aria-expanded', 'true');
      if (speechLangMenu.id) {
        speechLangTrigger.setAttribute('aria-controls', speechLangMenu.id);
      }
      syncSpeechLangActiveDescendant(selectedIdx);
    }
  }

  function closeSpeechLangMenu() {
    if (!speechLangEl) return;
    speechLangEl.classList.remove('is-open');
    if (speechLangMenu) speechLangMenu.classList.remove('is-open');
    if (speechLangTrigger) {
      speechLangTrigger.setAttribute('aria-expanded', 'false');
      speechLangTrigger.removeAttribute('aria-controls');
      speechLangTrigger.removeAttribute('aria-activedescendant');
    }
  }

  function focusSpeechLangOption(idx) {
    if (!speechLangOptions.length) return;
    var clamped = ((idx % speechLangOptions.length) + speechLangOptions.length) % speechLangOptions.length;
    syncSpeechLangActiveDescendant(clamped);
    speechLangOptions[clamped].focus();
  }

  function handleSpeechLangKeydown(e) {
    if (e.isComposing || e.keyCode === 229) return;
    var isOpen = speechLangEl && speechLangEl.classList.contains('is-open');
    if (e.key === 'Escape') {
      if (isOpen) {
        e.preventDefault();
        e.stopPropagation();
        closeSpeechLangMenu();
        if (speechLangTrigger) speechLangTrigger.focus();
      }
      return;
    }
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      if (!isOpen) {
        openSpeechLangMenu();
        focusSpeechLangOption(activeSpeechLangIdx);
        return;
      }
      var curIdx = speechLangOptions.indexOf(document.activeElement);
      if (curIdx < 0) curIdx = activeSpeechLangIdx;
      var nextIdx =
        (curIdx + (e.key === 'ArrowDown' ? 1 : -1) + speechLangOptions.length) %
        speechLangOptions.length;
      focusSpeechLangOption(nextIdx);
      return;
    }
    if (e.key === 'Home' && isOpen) {
      e.preventDefault();
      focusSpeechLangOption(0);
      return;
    }
    if (e.key === 'End' && isOpen) {
      e.preventDefault();
      focusSpeechLangOption(speechLangOptions.length - 1);
      return;
    }
    if ((e.key === 'Enter' || e.key === ' ') && isOpen) {
      var focusedOptIdx = speechLangOptions.indexOf(document.activeElement);
      if (focusedOptIdx >= 0) {
        e.preventDefault();
        setSpeechLang(speechLangOptions[focusedOptIdx].getAttribute('data-value') || 'auto');
        closeSpeechLangMenu();
        if (speechLangTrigger) speechLangTrigger.focus();
      }
    }
  }

  if (speechLangEl && speechLangTrigger && speechLangMenu) {
    speechLangTrigger.addEventListener('click', function (e) {
      e.stopPropagation();
      if (speechLangEl.classList.contains('is-open')) {
        closeSpeechLangMenu();
      } else {
        openSpeechLangMenu();
      }
    });
    speechLangOptions.forEach(function (opt, idx) {
      opt.addEventListener('focus', function () {
        syncSpeechLangActiveDescendant(idx);
      });
      opt.addEventListener('click', function (e) {
        e.stopPropagation();
        setSpeechLang(opt.getAttribute('data-value') || 'auto');
        closeSpeechLangMenu();
        speechLangTrigger.focus();
      });
    });
    speechLangEl.addEventListener('keydown', handleSpeechLangKeydown);
    speechLangMenu.addEventListener('keydown', handleSpeechLangKeydown);
    document.addEventListener('click', function (e) {
      if (!speechLangEl.contains(e.target) && !speechLangMenu.contains(e.target)) {
        closeSpeechLangMenu();
      }
    });
    window.addEventListener(
      'scroll',
      function () {
        if (speechLangEl.classList.contains('is-open')) closeSpeechLangMenu();
      },
      { passive: true, capture: true }
    );
    window.addEventListener(
      'resize',
      function () {
        if (speechLangEl.classList.contains('is-open')) closeSpeechLangMenu();
      },
      { passive: true }
    );
  }
  var speechPlayBtn = document.getElementById('speechPlayBtn');
  var speechPlayLabel = document.getElementById('speechPlayLabel');
  var speechStopBtn = document.getElementById('speechStopBtn');
  var speechWavBtn = document.getElementById('speechWavBtn');
  var speechStatus = document.getElementById('speechStatus');
  var speechChips = Array.prototype.slice.call(document.querySelectorAll('[data-speech]'));
  var lastSpeechAudio = null;
  var activeKlattMod = null;
  var playToken = 0;

  function setStatus(el, text, cls) {
    if (!el) return;
    el.className = 'transport-status' + (cls ? ' ' + cls : '');
    el.textContent = text;
  }

  function stopAllAudio() {
    playToken += 1;
    if (activeKlattMod && typeof activeKlattMod.stop === 'function') {
      try {
        activeKlattMod.stop();
      } catch (e) {
        // ignore
      }
    }
    if (speechPlayBtn) speechPlayBtn.classList.remove('is-playing');
    if (speechPlayLabel) speechPlayLabel.textContent = '合成试听';
    if (speechStopBtn) speechStopBtn.disabled = true;
    if (singPlayBtn) singPlayBtn.classList.remove('is-playing');
    if (singPlayLabel) singPlayLabel.textContent = '歌唱试听';
    if (singStopBtn) singStopBtn.disabled = true;
  }

  speechChips.forEach(function (chip) {
    chip.addEventListener('click', function () {
      if (speechInput) speechInput.value = chip.getAttribute('data-speech') || '';
      setSpeechLang(chip.getAttribute('data-lang') || 'auto');
      speechChips.forEach(function (c) {
        c.classList.toggle('is-active', c === chip);
      });
    });
  });

  if (speechClearBtn && speechInput) {
    speechClearBtn.addEventListener('click', function () {
      speechInput.value = '';
      speechInput.focus();
      speechChips.forEach(function (c) {
        c.classList.remove('is-active');
      });
    });
  }

  function runSpeechSynthesis() {
    var text = speechInput ? speechInput.value.trim() : '';
    if (!text) {
      setStatus(speechStatus, '请先输入汉字、拼音、英语、日语或 /IPA/ 文本', 'is-error');
      return;
    }
    stopAllAudio();
    var myToken = playToken;
    var lang = curSpeechLang || 'auto';
    if (speechPlayBtn) speechPlayBtn.classList.add('is-playing');
    if (speechPlayLabel) speechPlayLabel.textContent = '合成中…';
    if (speechStopBtn) speechStopBtn.disabled = false;
    setStatus(speechStatus, '正在加载物理声道引擎（' + curVoiceId + '）…', '');

    loadKlattBrowserModule()
      .then(function (mod) {
        if (myToken !== playToken) return null;
        activeKlattMod = mod;
        if (!mod || typeof mod.synthesizeAsync !== 'function' || typeof mod.playPcm !== 'function') {
          throw new Error('browser API 不可用');
        }
        return mod.synthesizeAsync(text, {
          lang: lang,
          voice: curVoiceId,
          sampleRate: 24000
        });
      })
      .then(function (res) {
        if (!res || myToken !== playToken) return null;
        lastSpeechAudio = { pcm: res.pcm, sampleRate: res.sampleRate || 24000, voice: curVoiceId };
        if (speechWavBtn) speechWavBtn.disabled = false;
        var dur = Number(res.duration != null ? res.duration : res.durationSec || 0);
        var phoneCnt =
          res.groundTruth && res.groundTruth.phones ? res.groundTruth.phones.length : 0;
        if (speechPlayLabel) speechPlayLabel.textContent = '播放中…';
        setStatus(
          speechStatus,
          '播放中 · ' +
            curVoiceId +
            ' · ' +
            (res.sampleRate || 24000) +
            ' Hz · ' +
            dur.toFixed(2) +
            ' s · ' +
            phoneCnt +
            ' 音素',
          'is-ok'
        );
        return activeKlattMod.playPcm(res.pcm, res.sampleRate || 24000);
      })
      .then(function (finished) {
        if (myToken !== playToken) return;
        if (finished !== null) {
          setStatus(speechStatus, '试听完成 · 可自由修改文本、切换音色或下载 WAV', 'is-ok');
        }
      })
      .catch(function (err) {
        if (myToken !== playToken) return;
        setStatus(
          speechStatus,
          '合成或加载失败（' +
            ((err && err.message) || '网络受限') +
            '），本地可 npm install / pip install klatt-lf-synth 体验',
          'is-error'
        );
      })
      .finally(function () {
        if (myToken !== playToken) return;
        if (speechPlayBtn) speechPlayBtn.classList.remove('is-playing');
        if (speechPlayLabel) speechPlayLabel.textContent = '合成试听';
        if (speechStopBtn) speechStopBtn.disabled = true;
      });
  }

  if (speechPlayBtn) speechPlayBtn.addEventListener('click', runSpeechSynthesis);
  if (speechInput) {
    speechInput.addEventListener('keydown', function (e) {
      if (e.key === 'Enter') {
        e.preventDefault();
        runSpeechSynthesis();
      }
    });
  }
  if (speechStopBtn) {
    speechStopBtn.addEventListener('click', function () {
      stopAllAudio();
      setStatus(speechStatus, '已停止播放', '');
    });
  }
  if (speechWavBtn) {
    speechWavBtn.addEventListener('click', function () {
      if (lastSpeechAudio) {
        triggerWavDownload(lastSpeechAudio, 'klatt-speech-' + lastSpeechAudio.voice + '.wav');
      }
    });
  }

  /* Singing Transport */
  var SINGING_PRESETS = {
    zh_molihua:
      "@bpm 86 @lang zh @style ballad @tonemode ornamental @key D4\n" +
      "3/1 好  3/0.5 一  5/0.5 朵  6/0.5 美  1'/0.5 丽  1'/0.5 的  6/0.5 -  |  5/1 茉  5/0.5 莉  6/0.5 -  5/1.5 花  0/0.5 换气\n" +
      "5/1 芬  5/1 芳  5/1 美  3/0.5 丽  5/0.5 -  |  6/1 满  6/1 枝  5/1.5 ya1",
    en_twinkle:
      '@bpm 96 @lang en @style pop\n' +
      'C4/1 Twinkle  C4/1 +  G4/1 twinkle  G4/1 +  A4/1 little  A4/1 +  G4/2 star  0/0.5 br\n' +
      'F4/1 how  F4/1 I  E4/1 wonder  E4/1 +  D4/1 what  D4/1 you  C4/2 are',
    ja_sakura:
      '@bpm 76 @lang ja @style classical\n' +
      'A4/1 さ  A4/1 く  B4/2 ら  |  A4/1 さ  A4/1 く  B4/2 ら\n' +
      'A4/1 や  B4/1 よ  C5/1 い  B4/1 の  |  A4/1 そ  B4/0.5 ら  A4/0.5 -  F4/1.5 わ'
  };

  var singingInput = document.getElementById('singingInput');
  var singPlayBtn = document.getElementById('singPlayBtn');
  var singPlayLabel = document.getElementById('singPlayLabel');
  var singStopBtn = document.getElementById('singStopBtn');
  var singWavBtn = document.getElementById('singWavBtn');
  var singStatus = document.getElementById('singStatus');
  var songChips = Array.prototype.slice.call(document.querySelectorAll('[data-song]'));
  var lastSingAudio = null;

  songChips.forEach(function (chip) {
    chip.addEventListener('click', function () {
      var id = chip.getAttribute('data-song');
      if (singingInput && id && SINGING_PRESETS[id]) {
        singingInput.value = SINGING_PRESETS[id];
      }
      songChips.forEach(function (c) {
        c.classList.toggle('is-active', c === chip);
      });
    });
  });

  function runSingingSynthesis() {
    var dsl = singingInput ? singingInput.value.trim() : '';
    if (!dsl) {
      setStatus(singStatus, '请先输入或选择曲谱 DSL', 'is-error');
      return;
    }
    stopAllAudio();
    var myToken = playToken;
    if (singPlayBtn) singPlayBtn.classList.add('is-playing');
    if (singPlayLabel) singPlayLabel.textContent = '合成中…';
    if (singStopBtn) singStopBtn.disabled = false;
    setStatus(singStatus, '正在编译曲谱并物理合成歌声（' + curVoiceId + '）…', '');

    var singOpts = { voice: curVoiceId, sampleRate: 24000 };
    if (curVoiceId.indexOf('male') === 0 && !/@transpose\b/i.test(dsl)) {
      singOpts.transposeSemitones = -12;
    }

    loadKlattBrowserModule()
      .then(function (mod) {
        if (myToken !== playToken) return null;
        activeKlattMod = mod;
        if (!mod || typeof mod.singAsync !== 'function' || typeof mod.playPcm !== 'function') {
          throw new Error('当前加载的 browser 模块缺少 singAsync / playPcm 接口');
        }
        return mod.singAsync(dsl, singOpts);
      })
      .then(function (res) {
        if (!res || myToken !== playToken) return null;
        lastSingAudio = { pcm: res.pcm, sampleRate: res.sampleRate || 24000, voice: curVoiceId };
        if (singWavBtn) singWavBtn.disabled = false;
        var dur = Number(res.duration != null ? res.duration : res.durationSec || 0);
        var bpm = res.meta && res.meta.bpm ? res.meta.bpm : 92;
        var noteCnt =
          res.meta && res.meta.pitchedNoteCount != null ? res.meta.pitchedNoteCount : 0;
        if (singPlayLabel) singPlayLabel.textContent = '演唱中…';
        setStatus(
          singStatus,
          '演唱中 · ' +
            curVoiceId +
            ' · ' +
            bpm +
            ' BPM · ' +
            dur.toFixed(2) +
            ' s · ' +
            noteCnt +
            ' 音符',
          'is-ok'
        );
        return activeKlattMod.playPcm(res.pcm, res.sampleRate || 24000);
      })
      .then(function (finished) {
        if (myToken !== playToken) return;
        if (finished !== null) {
          setStatus(singStatus, '演唱完成 · 可直接改词改调、换音色或下载 WAV', 'is-ok');
        }
      })
      .catch(function (err) {
        if (myToken !== playToken) return;
        setStatus(
          singStatus,
          '歌唱合成失败（' + ((err && err.message) || '曲谱语法或网络受限') + '）',
          'is-error'
        );
      })
      .finally(function () {
        if (myToken !== playToken) return;
        if (singPlayBtn) singPlayBtn.classList.remove('is-playing');
        if (singPlayLabel) singPlayLabel.textContent = '歌唱试听';
        if (singStopBtn) singStopBtn.disabled = true;
      });
  }

  if (singPlayBtn) singPlayBtn.addEventListener('click', runSingingSynthesis);
  if (singStopBtn) {
    singStopBtn.addEventListener('click', function () {
      stopAllAudio();
      setStatus(singStatus, '已停止播放', '');
    });
  }
  if (singWavBtn) {
    singWavBtn.addEventListener('click', function () {
      if (lastSingAudio) {
        triggerWavDownload(lastSingAudio, 'klatt-singing-' + lastSingAudio.voice + '.wav');
      }
    });
  }

  /* ============================================================
     6. CODE TABS, LIGHTWEIGHT HIGHLIGHT & COPY HELPERS
  ============================================================ */
  function highlightCodeBlocks() {
    var tokenRe =
      /(\/\/[^\n]*|'(?:\\.|[^'\\])*'|"(?:\\.|[^"\\])*"|`(?:\\.|[^`\\])*`|#[^\n]*|\b(?:import|from|as|def|assert|await|const|let|return|true|false|null|True|False|None)\b|\b\d+(?:\.\d+)?\b)/g;
    document.querySelectorAll('.code-panel code').forEach(function (codeEl) {
      var raw = codeEl.textContent || '';
      var out = '';
      var last = 0;
      raw.replace(tokenRe, function (match, _g, offset) {
        out += escHtml(raw.slice(last, offset));
        var cls = 'tok-num';
        if (match.slice(0, 2) === '//' || match[0] === '#') cls = 'tok-cm';
        else if (match[0] === "'" || match[0] === '"' || match[0] === '`') cls = 'tok-str';
        else if (/^[A-Za-z]/.test(match)) cls = 'tok-kw';
        out += '<span class="' + cls + '">' + escHtml(match) + '</span>';
        last = offset + match.length;
        return match;
      });
      out += escHtml(raw.slice(last));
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
      }, 1500);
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
      copyTextWithFeedback(activePanel ? (activePanel.textContent || '').trim() : '', btn, '复制');
    });
  });
})();
