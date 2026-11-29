import { getTranslations } from 'next-intl/server';

type Node = { key: string; x: number; y: number; main?: boolean };

const W = 140;
const H = 56;

const NODES: Node[] = [
  { key: 'browser', x: 8, y: 24 },
  { key: 'access', x: 208, y: 24 },
  { key: 'web', x: 408, y: 24, main: true },
  { key: 'upload', x: 608, y: 24 },
  { key: 'storage', x: 808, y: 24 },
  { key: 'database', x: 408, y: 184 },
  { key: 'worker', x: 608, y: 184, main: true },
  { key: 'ai', x: 808, y: 184 },
];

type Edge = { from: [number, number]; to: [number, number]; label?: string; at?: [number, number] };

const right = (n: Node): [number, number] => [n.x + W, n.y + H / 2];
const left = (n: Node): [number, number] => [n.x, n.y + H / 2];
const bottom = (n: Node): [number, number] => [n.x + W / 2, n.y + H];
const top = (n: Node): [number, number] => [n.x + W / 2, n.y];
const node = (key: string): Node => {
  const found = NODES.find((item) => item.key === key);

  if (!found) {
    throw new Error(`Unknown diagram node ${key}`);
  }

  return found;
};

/** Static system schematic: 1 px traces, square pads, no decoration beyond the brand. */
export const ArchitectureDiagram = async () => {
  const t = await getTranslations('howItWorks');
  const edges: Edge[] = [
    { from: right(node('browser')), to: left(node('access')) },
    { from: right(node('access')), to: left(node('web')) },
    { from: right(node('web')), to: left(node('upload')), label: t('edges.files'), at: [578, 44] },
    { from: right(node('upload')), to: left(node('storage')) },
    {
      from: bottom(node('web')),
      to: top(node('database')),
      label: t('edges.state'),
      at: [500, 136],
    },
    {
      from: right(node('database')),
      to: left(node('worker')),
      label: t('edges.queue'),
      at: [578, 204],
    },
    { from: top(node('worker')), to: [878, 132], label: t('edges.objects'), at: [778, 126] },
    { from: right(node('worker')), to: left(node('ai')), label: t('edges.prompt'), at: [778, 204] },
  ];

  return (
    <div className="overflow-x-auto border border-line bg-surface">
      <svg
        viewBox="0 0 956 264"
        role="img"
        aria-labelledby="architecture-title"
        className="block w-full min-w-[720px] font-mono"
      >
        <title id="architecture-title">{t('architectureText')}</title>
        {/* worker → storage trace: up from the worker, across, up into RustFS */}
        <polyline
          points={`${top(node('worker')).join(',')} 678,132 878,132 ${bottom(node('storage')).join(',')}`}
          fill="none"
          className="stroke-line"
          strokeWidth={1}
        />
        {edges
          .filter((edge) => edge.label !== t('edges.objects'))
          .map((edge) => (
            <line
              key={`${edge.from.join()}-${edge.to.join()}`}
              x1={edge.from[0]}
              y1={edge.from[1]}
              x2={edge.to[0]}
              y2={edge.to[1]}
              className="stroke-line"
              strokeWidth={1}
            />
          ))}
        {edges.map((edge) =>
          edge.label && edge.at ? (
            <text
              key={edge.label}
              x={edge.at[0]}
              y={edge.at[1]}
              textAnchor="middle"
              className="fill-azure text-[10px]"
            >
              {edge.label}
            </text>
          ) : null,
        )}
        {/* tusd calls the web app back with hooks */}
        <text x={578} y={72} textAnchor="middle" className="fill-muted text-[10px]">
          ← {t('edges.hooks')}
        </text>
        {NODES.map((item) => (
          <g key={item.key}>
            <rect
              x={item.x}
              y={item.y}
              width={W}
              height={H}
              className={item.main ? 'fill-ground stroke-azure' : 'fill-ground stroke-line'}
              strokeWidth={1}
            />
            <text x={item.x + 12} y={item.y + 24} className="fill-ink text-[12px]">
              {t(`nodes.${item.key}`)}
            </text>
            <text x={item.x + 12} y={item.y + 42} className="fill-muted text-[10px]">
              {t(`nodes.${item.key}Note`)}
            </text>
          </g>
        ))}
      </svg>
    </div>
  );
};
