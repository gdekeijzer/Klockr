import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { Logo, LogoMark } from './brand/Logo';
import { Icon } from './Icon';

/** Shared V2 brand/icon primitives: accessible naming rules (DESIGN_SYSTEM §4, §8). */
describe('Logo and Icon', () => {
  it('names the logo "KLOCKR" as one image', () => {
    const html = renderToStaticMarkup(createElement(Logo, { height: 20 }));
    expect(html).toContain('role="img"');
    expect(html).toContain('aria-label="KLOCKR"');
    expect(html).toContain('height="20"');
  });

  it('keeps the mark and icons decorative unless titled', () => {
    expect(renderToStaticMarkup(createElement(LogoMark))).toContain('aria-hidden="true"');
    expect(renderToStaticMarkup(createElement(Icon, { name: 'stop' }))).toContain(
      'aria-hidden="true"',
    );
    const titled = renderToStaticMarkup(createElement(Icon, { name: 'lock', title: 'Locked' }));
    expect(titled).toContain('aria-label="Locked"');
    expect(titled).not.toContain('aria-hidden');
  });

  it('draws transport glyphs filled and other icons as outlines', () => {
    expect(renderToStaticMarkup(createElement(Icon, { name: 'play' }))).toContain(
      'fill="currentColor"',
    );
    expect(renderToStaticMarkup(createElement(Icon, { name: 'clock' }))).toContain('fill="none"');
  });
});
