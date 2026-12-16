import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { Markdown } from '../src/components/notes/Markdown';
import { noteImages } from '../src/lib/noteImages';
import { ONE_DARK_PRO_THEMES } from '../src/theme';

const file = '0123456789abcdef.png';
const render = (text: string, domain: 'PERSONAL' | 'WORK' | 'EXTRAS' = 'PERSONAL') =>
  renderToStaticMarkup(createElement(Markdown, { text, ...noteImages(domain), t: ONE_DARK_PRO_THEMES['one-dark-pro'] }));

test('image tokens resolve within the note domain after moves and retain inline, code and link behavior', () => {
  const image = `![photo](../../WORK/Assets/${file})`;
  const html = render('before\n' + image + '\nafter');
  assert.ok(html.includes(`<img src="/api/vault/assets/PERSONAL/${file}" alt="photo"`));
  assert.match(html, /max-width:100%;display:block/);
  assert.match(render('inline ' + image, 'WORK'), /WORK\/0123456789abcdef.png.*display:inline/);
  assert.doesNotMatch(render('`' + image + '`'), /<img/);
  assert.match(render('[label](https://example.org)'), /href="https:\/\/example.org"/);
  assert.match(render('![missing](other.png)'), /Image unavailable.*missing/);
});

test('data and external images never load automatically, WORK offers only a link', () => {
  const text = `![local](data:image/png;base64,AAAA) ![site](https://host.test/Assets/${file})`;
  for (const domain of ['PERSONAL', 'EXTRAS', 'WORK'] as const) {
    const html = render(text, domain);
    assert.doesNotMatch(html, /<img|data:image|preload/);
    if (domain === 'WORK') {
      assert.match(html, /href="https:\/\/host.test/);
      assert.doesNotMatch(html, />Load</);
    } else {
      assert.match(html, /External image · .*host.test/);
      assert.match(html, />Load</);
    }
  }
});

test('phone photo embed renders in the viewer and other attachments remain links', () => {
  const html = render('![[image.jpg]]');
  assert.match(html, /<img src="\/api\/vault\/assets\/PERSONAL\/image.jpg" alt="image.jpg"/);
  assert.match(render('![[Pasted image.JPEG|Trip]]'), /Pasted%20image.JPEG" alt="Trip"/);
  assert.match(render('![[photo.heic]]'), /href="\/api\/vault\/assets\/PERSONAL\/photo.heic"/);
  assert.doesNotMatch(render('[[photo.jpg]] ![[photo.heic]] `![[image.jpg]]` ![[WORK/photo.jpg]]'), /<img/);
  assert.doesNotMatch(render('~~~\n![[image.jpg]]\n~~~'), /<img/);
});

test('editor preview and reader use the file stem and display title, retaining alias lookup', async () => {
  const { noteLink, resolveWikilink } = await import('../src/lib/noteImages');
  const note = { id: 'old-id', author: 'user', title: 'My trip', aliases: ['Vacation'], relPath: 'PERSONAL/Notes/trip.md' };
  const text = noteLink(note);
  assert.equal(text, '[[trip|My trip]]');
  const html = renderToStaticMarkup(createElement(Markdown, {
    text, onWikilink: () => {}, t: ONE_DARK_PRO_THEMES['one-dark-pro'],
  }));
  assert.match(html, /title="Open trip">My trip<\/button>/);
  for (const target of ['trip', 'Vacation', 'My trip', 'old-id']) {
    assert.equal(resolveWikilink(target, [note as import('../src/lib/vaultApi').NoteSummary]), note);
  }
});

test('copies a disambiguated wiki ID when multiple notes share the index file name', async () => {
  const { noteLink } = await import('../src/lib/noteImages');
  const note = { id: 'wiki-app/WORK-2', author: 'wiki-curator', title: 'App',
    relPath: 'WORK/Wiki/Projects/App/index.md' };
  assert.equal(noteLink(note), '[[wiki-app/WORK-2|App]]');
  assert.equal(noteLink({ ...note, relPath: 'WORK/Notes/App.md' }), '[[wiki-app/WORK-2|App]]');
});
