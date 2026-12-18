import { RewardIcon } from './RewardIcon';
import { TaskIcon } from './TaskPresentation';

const yellow = '#ffcc65',
  blue = '#89cbfc',
  green = '#77d5ac',
  red = '#ff897d',
  brown = '#cb8557';
const sparkle = <path d="M25 1L27 6L31 8L27 10L25 15L23 10L18 8L23 6Z" fill={yellow} />;
const cloth = <path d="M3 19L19 13L29 23L12 29Z" fill={blue} />;
const fork = <path d="M4 5V13H8V5M6 13V27M27 27V5L24 15H27" />;
const vacuum = (
  <>
    <rect x="14" y="21" width="16" height="6" rx="3" fill={red} />
    <path d="M22 21L29 5" strokeWidth="3" />
  </>
);
const shirt = <path d="M11 4Q16 11 21 4L29 10L25 16L22 14V27H10V14L7 16L3 10Z" fill={green} />;
const towel = (
  <>
    <rect x="3" y="15" width="26" height="12" rx="3" fill={blue} />
    <rect x="5" y="7" width="22" height="10" rx="3" fill={red} />
    <path d="M8 12H24M7 21H25" />
  </>
);
const car = (
  <>
    <path d="M2 23V15L7 13L12 7H23L27 14L30 16V23Z" fill={yellow} />
    <path d="M8 14H27M18 7V14" />
    <circle cx="9" cy="24" r="4" fill="white" />
    <circle cx="24" cy="24" r="4" fill="white" />
  </>
);
const plate = <circle cx="16" cy="16" r="9" fill="#fafafa" />;
const basket = <path d="M3 13H29L25 28H7Z" fill={green} />;
const images: Record<number, React.ReactNode> = {
  1: (
    <>
      <path fill={blue} d="M3 9L11 7Q14 17 26 18L30 26H3Z" />
      <path d="M3 22H28M12 17L16 13M17 19L20 16" />
    </>
  ),
  2: (
    <>
      {cloth}
      {sparkle}
    </>
  ),
  3: (
    <>
      {plate}
      {fork}
      <circle cx="16" cy="16" r="5" fill={blue} />
    </>
  ),
  4: (
    <>
      <ellipse cx="16" cy="24" rx="14" ry="5" fill={blue} />
      <ellipse cx="16" cy="19" rx="14" ry="5" fill="white" />
      <path d="M16 14V2M11 7L16 2L21 7" />
    </>
  ),
  5: (
    <>
      <rect x="5" y="7" width="22" height="16" rx="5" fill={green} />
      <path d="M3 25V14H8V19H24V14H29V25Z" fill={green} />
      {sparkle}
    </>
  ),
  6: (
    <>
      <path d="M2 25H6V18H11V11H17V5H21" strokeWidth="3" />
      {vacuum}
    </>
  ),
  7: (
    <>
      <path d="M3 28V4H18V28Z" fill={blue} />
      <path d="M13 16H15" />
      {vacuum}
    </>
  ),
  8: (
    <>
      <path d="M2 7V25M2 13H20V21H2Z" fill={blue} />
      {vacuum}
    </>
  ),
  9: (
    <>
      <path d="M2 27V12L12 3L22 12V27Z" fill={yellow} />
      <path d="M7 14H13V20H7Z" fill="white" />
      {vacuum}
    </>
  ),
  10: (
    <>
      <path d="M3 25L19 12" strokeWidth="5" />
      <ellipse cx="12" cy="16" rx="10" ry="6" transform="rotate(-35 12 16)" fill={red} />
      {sparkle}
    </>
  ),
  11: (
    <>
      <ellipse cx="14" cy="16" rx="11" ry="14" fill={blue} />
      <path d="M8 18L16 9M12 21L18 14" stroke="white" />
      {sparkle}
    </>
  ),
  12: (
    <>
      <path d="M2 17H30Q28 28 16 28Q4 28 2 17Z" fill={blue} />
      <path d="M10 17V8Q10 1 17 5V10" strokeWidth="3" />
      {sparkle}
    </>
  ),
  13: (
    <>
      <path d="M4 10V24Q12 32 22 24V10Z" fill="white" />
      <ellipse cx="13" cy="10" rx="9" ry="6" fill="white" />
      <ellipse cx="13" cy="10" rx="3" ry="2" fill={brown} />
      <path d="M22 10L29 23L22 27Z" fill="white" />
    </>
  ),
  14: (
    <>
      <path d="M2 28H30" strokeWidth="3" />
      {[red, blue, yellow].map((c, i) => (
        <rect key={c} x={4 + i * 8} y={5 + i * 2} width="7" height={22 - i * 2} fill={c} />
      ))}
    </>
  ),
  15: (
    <>
      {towel}
      <path d="M7 7L16 15L25 7" fill={yellow} />
    </>
  ),
  16: (
    <>
      {[red, green, yellow].map((c, i) => (
        <path key={c} transform={'translate(' + i * 9 + ' 0)'} d="M4 28V9L7 3L10 9V28Z" fill={c} />
      ))}
    </>
  ),
  18: (
    <>
      {[red, blue].map((c, i) => (
        <path
          key={c}
          transform={'translate(' + i * 13 + ' 0)'}
          d="M8 5H16V23L8 28Q0 27 3 21L8 17Z"
          fill={c}
        />
      ))}
    </>
  ),
  19: towel,
  20: (
    <>
      <rect x="4" y="2" width="24" height="28" rx="3" fill="white" />
      <circle cx="16" cy="18" r="8" fill={blue} />
      <path d="M4 8H28M8 5H13M10 18Q13 15 16 18T22 18" />
    </>
  ),
  21: (
    <>
      <rect x="4" y="2" width="24" height="28" rx="3" fill={yellow} />
      <circle cx="16" cy="18" r="8" fill="white" />
      <path d="M4 8H28M8 5H13M14 22C10 19 18 17 14 14M19 22C15 19 23 17 19 14" />
    </>
  ),
  22: (
    <>
      {shirt}
      <path d="M3 21H29M7 17L3 21L7 25M25 17L29 21L25 25" strokeWidth="2.5" />
    </>
  ),
  23: (
    <>
      <rect x="4" y="3" width="24" height="26" rx="2" fill={brown} />
      <path d="M16 3V29M11 15V18M21 15V18" />
      <g transform="translate(0 11) scale(.7)">{shirt}</g>
    </>
  ),
  24: (
    <>
      <path d="M5 13H27V24Q27 29 22 29H10Q5 29 5 24Z" fill={red} />
      <path d="M2 16H5M27 16H30M3 11H29M13 11V8H19V11M9 8Q5 5 9 2M23 8Q19 5 23 2" />
    </>
  ),
  26: (
    <>
      <path d="M3 6H27V27H3Z" fill={brown} />
      <path d="M15 6V27M10 12V16M20 12V16" />
      {sparkle}
    </>
  ),
  27: (
    <>
      <path d="M3 9L23 3L29 24L9 29Z" fill="white" />
      <path d="M8 13L20 9M10 18L22 14M11 23L23 19" />
    </>
  ),
  28: (
    <>
      {fork}
      <ellipse cx="16" cy="10" rx="4" ry="6" fill={blue} />
      <path d="M16 16V27" />
    </>
  ),
  29: (
    <>
      <path d="M14 28V13M14 25Q4 25 4 17Q14 18 14 25Z" fill={green} />
      <circle cx="14" cy="10" r="7" fill={red} />
      <circle cx="14" cy="10" r="3" fill={yellow} />
      <path d="M26 5Q17 17 26 17Q34 17 26 5Z" fill={blue} />
    </>
  ),
  31: (
    <>
      <circle cx="11" cy="11" r="7" fill={red} />
      <path d="M17 11L24 5L30 14L23 20Z" fill={yellow} />
      {basket}
    </>
  ),
  32: (
    <>
      <path d="M6 26L26 3M5 25Q0 8 24 6Q27 28 5 25Z" fill="#ed9845" />
      <path d="M5 25L20 11M13 17V12M13 17H19" />
    </>
  ),
  33: (
    <>
      <path d="M16 24V10Q5 11 4 3Q13 0 16 10Q19 0 28 3Q26 12 16 10Z" fill={green} />
      <path d="M8 30L16 22L24 30M16 22V30" stroke={brown} />
    </>
  ),
  34: (
    <>
      <circle cx="8" cy="22" r="6" fill={blue} />
      <circle cx="24" cy="22" r="6" fill={blue} />
      <path d="M8 22L13 12H20L16 22H8M16 22L11 9H8M24 22L19 6H24" strokeWidth="2" />
    </>
  ),
  35: (
    <>
      {car}
      {sparkle}
    </>
  ),
  36: (
    <>
      <g transform="scale(.75)">{car}</g>
      {vacuum}
    </>
  ),
};
export function BonusIcon({ id }: { id: string }) {
  const n = Number(id.slice(6));
  if (n === 25) return <RewardIcon id="persoenlich-04" />;
  if (!images[n]) return <TaskIcon title={n === 17 ? 'Müll' : 'Fegen und aufräumen'} size={40} />;
  return (
    <svg
      aria-hidden="true"
      className="shrink-0"
      width="40"
      height="40"
      viewBox="0 0 32 32"
      stroke="#34384a"
      fill="none"
      strokeWidth="1.7"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      {images[n]}
    </svg>
  );
}
