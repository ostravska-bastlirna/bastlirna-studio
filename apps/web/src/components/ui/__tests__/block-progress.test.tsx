import { renderToStaticMarkup } from 'react-dom/server';

import { BlockProgress } from '../block-progress';

describe('BlockProgress', () => {
  it('reports real progress through ARIA and text', () => {
    const html = renderToStaticMarkup(
      <BlockProgress
        label="přepis"
        value={{ completed: 675, total: 2700, text: '675 / 2 700 s' }}
        blocks={8}
      />,
    );

    expect(html).toContain('aria-valuenow="25"');
    expect(html).toContain('aria-valuetext="675 / 2 700 s"');
    expect(html).toContain('25 %');
    expect(html.match(/flex-1 bg-azure"/g)).toHaveLength(2);
  });

  it('shows no number when progress cannot be measured', () => {
    const html = renderToStaticMarkup(<BlockProgress label="synchronizace" />);

    expect(html).toContain('aria-busy="true"');
    expect(html).not.toContain('aria-valuenow');
    expect(html).not.toContain('%');
  });

  it('clamps values outside the range', () => {
    const html = renderToStaticMarkup(
      <BlockProgress label="x" value={{ completed: 50, total: 10, text: '50 / 10' }} blocks={4} />,
    );

    expect(html).toContain('aria-valuenow="100"');
  });
});
