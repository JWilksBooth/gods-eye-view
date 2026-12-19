// Layer status texts arrive as English data and show in the UI language by
// their shape; English shows exactly as it came.
import assert from 'node:assert/strict';
import test from 'node:test';
import { setLocale, t } from '../i18n/index.js';
import { LOCALES } from '../i18n/locale.js';
import { createMarineSource } from '../layers/marine/source.js';
import { translateFeedError, translateStatusLine } from './statusText.js';

function inLocale(locale, run) {
  setLocale(locale);
  try {
    return run();
  } finally {
    setLocale('en');
  }
}

const STATUS_LINES = [
  'feed 1090 unreachable',
  'feeds 1090, entry 2 invalid',
  '3 heard · USB 5.8 msg/s · feed 1090 stale',
  '2 feeds live · 14 heard',
  'TTC 0 (95s old)',
  'TTC 0 · GO Transit 4 (95s old)',
  'Loading TTC, MiWay',
];

test('en: status lines and errors show as they came', () => {
  setLocale('en');
  for (const text of [
    ...STATUS_LINES,
    'ECCC HTTP 503',
    'GNSS feed unavailable (HTTP 503)',
    'Upstream response too large',
  ]) {
    assert.equal(translateFeedError(text), text);
    assert.equal(translateStatusLine(text), text);
  }
});

for (const locale of ['es', 'ru']) {
  test(`${locale}: a lone feed problem translates like a joined one`, () => {
    inLocale(locale, () => {
      const lone = translateFeedError('feed 1090 unreachable');
      assert.doesNotMatch(lone, /unreachable/, lone);
      assert.equal(
        translateFeedError('feed 1090 unreachable · 2 heard').split(' · ')[0],
        lone,
      );
    });
  });

  test(`${locale}: a feed with no band is named in the UI language`, () => {
    inLocale(locale, () => {
      const shown = translateFeedError('feeds 1090, entry 2 invalid');
      assert.doesNotMatch(shown, /\b(entry|invalid)\b/, shown);
      assert.ok(shown.includes(t('entry {n}', { n: 2 })), shown);
      assert.ok(shown.includes('1090'), shown);
    });
  });

  test(`${locale}: a quiet transit feed keeps its name and numbers`, () => {
    inLocale(locale, () => {
      const shown = translateStatusLine('TTC 0 · GO Transit 4 (95s old)');
      assert.doesNotMatch(shown, /\bold\b/, shown);
      assert.ok(shown.startsWith('TTC 0 · GO Transit 4 '), shown);
      assert.ok(shown.includes('95'), shown);
    });
  });

  test(`${locale}: a known error shows its catalog entry`, () => {
    inLocale(locale, () => {
      const text = 'Upstream response too large';
      assert.notEqual(t(text), text, 'the catalog has the entry');
      assert.equal(translateFeedError(text), t(text));
    });
  });
}

test('sea data that cannot be had reads so in every locale, with its status', async () => {
  for (const status of [404, 429, 503]) {
    const source = createMarineSource({
      fetchImpl: async () => new Response(null, { status }),
    });
    const { message } = await source
      .getDataset('ports')
      .then(assert.fail, (error) => error);
    assert.ok(message.endsWith(`(HTTP ${status})`), message);
    assert.equal(translateFeedError(message), message);
    for (const locale of LOCALES.filter((code) => code !== 'en')) {
      inLocale(locale, () => {
        const shown = translateFeedError(message);
        assert.doesNotMatch(shown, /Sea data/, `${locale}: ${shown}`);
        assert.ok(shown.includes(`HTTP ${status}`), `${locale}: ${shown}`);
      });
    }
  }
  inLocale('de', () => {
    assert.equal(
      translateFeedError('Sea data unavailable (HTTP 503)'),
      'Seedaten nicht verfügbar (HTTP 503)',
    );
  });
});

test('a keyed transit feed without its key reads as a key problem in every locale', () => {
  setLocale('en');
  assert.equal(
    translateFeedError('511 SF Bay feed needs a key'),
    '511 SF Bay feed needs a key',
  );
  inLocale('de', () => {
    assert.equal(
      translateFeedError('511 SF Bay feed needs a key'),
      'Feed 511 SF Bay benötigt einen Schlüssel',
    );
  });
  inLocale('ja', () => {
    assert.equal(
      translateFeedError('Metrolink feed needs a key'),
      'Metrolinkフィードにはキーが必要です',
    );
  });
});
