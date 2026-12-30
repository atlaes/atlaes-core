import { resolveTokens } from '@/content/tokens';
import { Inline } from '../ui/Inline';
import { CountUp } from '../motion/CountUp';
import { HERO_TILES } from './home-content';

/**
 * Rating tile on the hero (Figma 626:11320): figure + caption. A figure
 * never renders without its caption. The refund and timing figures are in
 * sections 08 and 11 (homepage handover, 30 December 2026).
 */
export function StatRow() {
  return (
    <div className="mk-stats">
      <ul className="mk-stat-grid mk-stat-grid-single">
        {HERO_TILES.map((tile, i) => (
          <li key={i} className="mk-stat">
            <span className="mk-stat-figure">
              <CountUp text={resolveTokens(tile.figure)} index={i} />
            </span>
            <span className="mk-stat-caption">
              <Inline
                x={tile.caption.x}
                sp={tile.caption.sp}
                linkClassName="mk-stat-link"
              />
            </span>
          </li>
        ))}
      </ul>
    </div>
  );
}
