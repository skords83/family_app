const gold = '#ffc54e',
  pink = '#ff8ab2',
  red = '#ff6b5b',
  blue = '#75baff',
  mint = '#68ddc3',
  brown = '#b96b43',
  cream = '#fff2ca';
function printer(big: boolean) {
  return (
    <>
      <rect x="3" y="3" width="26" height="26" rx="3" fill="#abbad2" />
      <path fill="white" d="M6 7H26V25H6Z" />
      <path d="M6 9H26M13 9V12L16 14L19 12V9" fill="#64748b" />
      <g transform={big ? 'translate(16 25)' : 'translate(16 25) scale(.5)'}>
        <path fill={big ? mint : gold} d="M-8 -10L0 -13L8 -10V-3L0 0L-8 -3Z" />
        <path d="M-8 -10L0 -7L8 -10M0 -7V0" />
      </g>
    </>
  );
}
function audio(half: boolean) {
  return (
    <>
      <path d="M4 20V14a12 12 0 0 1 24 0v6" strokeWidth="3" />
      <rect x="2" y="13" width="7" height="12" rx="3" fill={blue} />
      <rect x="23" y="13" width="7" height="12" rx="3" fill={blue} />
      <circle cx="16" cy="21" r="9" fill="white" />
      <path fill={gold} d={half ? 'M16 12a9 9 0 0 1 0 18Z' : 'M16 12a9 9 0 0 1 9 9H16Z'} />
    </>
  );
}
const star = 'M16 2L20 11L30 12L22 19L25 29L16 24L7 29L10 19L2 12L12 11Z';
const pictures: Record<string, React.ReactNode> = {
  'persoenlich-01': (
    <g transform="rotate(-30 16 16)">
      <path fill={pink} d="M10 16L2 9V23ZM22 16L30 9V23Z" />
      <circle cx="16" cy="16" r="8" fill={red} />
      <path d="M12 12Q18 14 19 20" stroke="white" strokeWidth="3" />
    </g>
  ),
  'persoenlich-02': (
    <>
      <path d="M2 6Q10 3 16 8Q22 3 30 6V27Q23 24 16 29Q9 24 2 27Z" fill={cream} />
      <path d="M16 8V29M20 13H26M20 17H26M20 21H24" />
      <path transform="translate(3 10) scale(.38)" d={star} fill={gold} strokeWidth="3" />
    </>
  ),
  'persoenlich-03': (
    <>
      <path fill="#edaa5b" d="M5 28V15C-6 2 26 -1 21 13V28Z" />
      <path fill="white" d="M15 27C5 23 14 11 19 12Q30 9 30 22Q29 31 15 27Z" />
      <circle cx="21" cy="20" r="5" fill={gold} />
    </>
  ),
  'persoenlich-04': (
    <>
      <path fill={pink} d="M3 16L21 6Q30 8 30 16V27H3Z" />
      <path d="M3 16H30M3 22H30" stroke={cream} strokeWidth="3" />
      <circle cx="19" cy="8" r="4" fill={red} />
      <path d="M19 4L23 1" />
    </>
  ),
  'persoenlich-05': (
    <>
      <circle cx="16" cy="16" r="11" fill="white" />
      <path fill={red} d="M16 23C0 12 15 8 16 13C17 8 32 12 16 23Z" />
      <path d="M2 6V13H5V6M3 13V27M30 27V6L28 16H30" />
    </>
  ),
  'persoenlich-06': printer(false),
  'persoenlich-07': (
    <>
      <rect x="2" y="6" width="28" height="22" rx="5" fill={brown} />
      <path d="M8 6V28M24 6V28" stroke={gold} strokeWidth="3" />
      <path d="M2 16H30" />
      <rect x="12" y="13" width="8" height="8" rx="2" fill={gold} />
      <circle cx="16" cy="17" r="1" />
    </>
  ),
  'persoenlich-08': printer(true),
  'gemeinsam-01': audio(false),
  'gemeinsam-02': (
    <g transform="rotate(15 16 16)">
      <rect x="5" y="5" width="22" height="22" rx="4" fill={red} />
      {[
        [10, 10],
        [22, 10],
        [16, 16],
        [10, 22],
        [22, 22],
      ].map(([x, y]) => (
        <circle key={x + '-' + y} cx={x} cy={y} r="2.3" fill="white" stroke="none" />
      ))}
    </g>
  ),
  'gemeinsam-03': audio(true),
  'gemeinsam-04': (
    <>
      <path d="M4 12Q5 6 11 8H21Q27 6 28 12L30 24Q28 30 21 21H11Q4 30 2 24Z" fill={blue} />
      <path d="M7 15H13M10 12V18" strokeWidth="2.5" />
      <circle cx="20" cy="16" r="2" fill={gold} />
      <circle cx="25" cy="13" r="2" fill={red} />
    </>
  ),
  'gemeinsam-05': (
    <>
      {[23, 18, 13].map((y) => (
        <ellipse key={y} cx="16" cy={y} rx="14" ry="6" fill="#efb15e" />
      ))}
      <path d="M9 13Q18 16 19 14V21Q22 24 23 21V13L16 9Z" fill={brown} />
      <path d="M10 10L16 6L23 9L17 13Z" fill="#fff486" />
    </>
  ),
  'gemeinsam-06': (
    <>
      <path d="M3 6Q16 0 29 6L16 30Z" fill={gold} />
      <path d="M4 7Q16 2 28 7" stroke={brown} strokeWidth="4" />
      <circle cx="12" cy="12" r="3" fill={red} />
      <circle cx="17" cy="20" r="3" fill={red} />
      <circle cx="21" cy="11" r="2" fill={red} />
    </>
  ),
  'kino-01': (
    <>
      <rect x="3" y="11" width="26" height="18" rx="2" fill="#54607b" />
      <path d="M3 11L2 6L27 2L28 7Z" fill="white" />
      <path d="M6 10L10 5M14 9L18 4M22 8L26 3" strokeWidth="3" />
      <path d="M13 15L22 20L13 25Z" fill="white" stroke="white" />
    </>
  ),
  'kino-02': (
    <>
      <path d="M5 15Q0 7 8 7Q10 0 16 5Q22 0 24 7Q32 6 27 15Z" fill="#ffdf81" />
      <path d="M4 12H28L25 29H7Z" fill={red} />
      <path d="M11 13L12 28M21 13L20 28" strokeWidth="4" stroke="white" />
    </>
  ),
  'kino-03': (
    <>
      <path d="M4 3H28L26 9V23L28 29H4L6 23V9Z" fill={red} />
      <path d="M6 7H26M6 25H26" />
      <ellipse cx="14" cy="14" rx="6" ry="5" fill={gold} />
      <path d="M12 19Q20 9 24 17Q21 27 12 19Z" fill="#ffe581" />
    </>
  ),
  'kino-04': (
    <>
      <path
        fill="#ff805f"
        d="M8 10C0 1 14 0 13 6H19C18 0 32 1 24 10Q27 14 23 16C32 14 29 24 23 21C31 32 16 32 16 26C16 32 1 32 9 21C3 24 0 14 9 16Q5 14 8 10Z"
      />
      <path d="M12 11h.5M20 11h.5M15 14h2" strokeWidth="2.6" />
      <ellipse cx="16" cy="21" rx="4" ry="3" fill="#ffb57d" stroke="none" />
    </>
  ),
  'kino-05': (
    <g transform="rotate(18 16 16)">
      <path d="M7 3H25V28H7Z" fill={brown} />
      <path d="M16 3V20M7 10H25" />
      <path d="M6 15L26 20V29H6Z" fill={pink} />
    </g>
  ),
  'kino-06': (
    <>
      {[-22, 0, 22].map((a) => (
        <g key={a} transform={'rotate(' + a + ' 16 25)'}>
          <rect x="14" y="3" width="4" height="26" rx="2" fill={brown} />
          <path d="M16 6V26" strokeDasharray="1 4" stroke="white" />
        </g>
      ))}
    </>
  ),
  'kino-07': (
    <>
      <path d="M7 13L16 30L25 13Z" fill={gold} />
      <circle cx="16" cy="11" r="9" fill={pink} />
      <path d="M11 10L13 7" stroke="white" strokeWidth="3" />
    </>
  ),
  'kino-08': (
    <g transform="rotate(-22 16 16)">
      <path d="M2 7H30V13a3 3 0 0 0 0 6V25H2V19a3 3 0 0 0 0-6Z" fill={gold} />
      <path d="M22 7V25" strokeDasharray="2 3" />
      <path transform="translate(5 9) scale(.45)" d={star} fill={red} strokeWidth="3" />
    </g>
  ),
  'sparziel-01': (
    <>
      <rect x="3" y="5" width="24" height="24" rx="5" fill={gold} />
      <path d="M9 8V26M15 8V26M21 8V26M6 11H24M6 17H24M6 23H24" stroke={brown} />
      <path d="M18 7Q24 1 30 7Q26 26 18 7Z" fill={red} />
      <path d="M21 3L24 6L27 3" stroke="#1b9161" strokeWidth="3" />
    </>
  ),
  'sparziel-02': (
    <>
      <circle cx="10" cy="13" r="7" fill={pink} />
      <circle cx="22" cy="13" r="7" fill={brown} />
      <circle cx="16" cy="8" r="6" fill={cream} />
      <path d="M2 14H30Q26 24 16 24Q6 24 2 14Z" fill={blue} />
      <path d="M16 24V29M10 29H22" strokeWidth="2.5" />
    </>
  ),
  'sparziel-03': (
    <>
      <path d="M13 11L28 2L30 19L16 17Z" fill="#ffe781" stroke="none" />
      <path d="M2 25L12 15V10L22 20H17L7 30Z" fill={blue} />
      <path d="M12 10L16 6L26 16L22 20Z" fill={gold} />
      <path d="M9 22L11 20" strokeWidth="3" />
    </>
  ),
  'sparziel-04': (
    <>
      <path d="M16 2L7 13H11L4 21H9L3 27H29L23 21H28L21 13H25Z" fill={brown} />
      <path d="M11 12L16 14L21 12M9 20L16 22L23 20" stroke="white" strokeWidth="2" />
      <circle cx="16" cy="8" r="2" fill={red} />
    </>
  ),
  'sparziel-05': (
    <>
      <path d="M8 8H2Q2 18 12 17M24 8H30Q30 18 20 17M16 20V27M10 28H22" strokeWidth="3" />
      <path d="M7 4H25Q25 21 16 21Q7 21 7 4Z" fill={gold} />
      <path d={star} fill="white" transform="translate(11 6) scale(.32)" />
    </>
  ),
  'sparziel-06': (
    <>
      <path d="M7 15Q16 -9 25 15" strokeWidth="3" />
      <path d="M3 14H29L25 28H7Z" fill="#ebb062" />
      <path d="M11 14L12 28M21 14L20 28M6 22H26" />
      <path d="M2 12H30V16H2Z" fill={red} />
      <path d="M12 14L20 24L28 14Z" fill={pink} />
    </>
  ),
  'sparziel-07': (
    <>
      <path d="M17 28C11 17 21 17 19 9C16 -1 30 -1 26 9C24 17 34 17 28 28Z" fill="white" />
      <path d="M19 11H26" stroke={red} strokeWidth="3" />
      <circle cx="11" cy="20" r="10" fill="#aa95ec" />
      <path d="M8 16h.1M13 15h.1M11 20h.1" strokeWidth="3" />
    </>
  ),
  'sparziel-08': (
    <>
      <circle cx="16" cy="16" r="13" fill={red} />
      <path
        d="M11 4Q16 2 21 4L18 11H14ZM11 28Q16 30 21 28L18 21H14ZM4 11Q2 16 4 21L11 18V14ZM28 11Q30 16 28 21L21 18V14Z"
        fill="white"
      />
      <circle cx="16" cy="16" r="6" fill="#7bdcea" />
    </>
  ),
  'sparziel-09': (
    <>
      <circle cx="24" cy="7" r="5" fill={gold} />
      <path d="M2 25L12 6L20 19L24 14L31 25Z" fill={mint} />
      <path d="M8 14L12 6L17 14L12 12Z" fill="white" />
      <path d="M4 29H28" stroke={blue} strokeWidth="3" />
    </>
  ),
};
export function RewardIcon({ id, size = 40 }: { id: string; size?: number }) {
  return (
    <svg
      aria-hidden="true"
      className="shrink-0 inline-block align-middle"
      width={size}
      height={size}
      viewBox="0 0 32 32"
      stroke="#34384a"
      fill="none"
      strokeWidth="1.7"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      {Object.prototype.hasOwnProperty.call(pictures, id) ? pictures[id] : <path d={star} fill={gold} />}
    </svg>
  );
}
