type TaskTime = {
  title: string;
  date?: string;
  start?: string | null;
  due?: string | null;
  available_from?: string | null;
  due_time?: string | null;
};

// Board and profile both supply Berlin dates and zero-padded local times.
function deadline(t: TaskTime) {
  return t.due || t.due_time || '24:00';
}
function time(t: TaskTime) {
  return t.start || t.available_from || deadline(t);
}
export function chronological(a: TaskTime, b: TaskTime) {
  return (
    (a.date || '').localeCompare(b.date || '') ||
    time(a).localeCompare(time(b)) ||
    deadline(a).localeCompare(deadline(b)) ||
    a.title.localeCompare(b.title, 'de')
  );
}

const tooth = <path fill="white" d="M12 5C3 1 2 9 5 14Q7 24 10 20L12 15L14 20Q17 24 19 14C22 9 21 1 12 5Z" />;
const brush = (
  <>
    <path d="M3 21L15 9" strokeWidth="5" />
    <path d="M3 21L15 9" stroke="#52d5cc" strokeWidth="2" />
    <path fill="white" d="M9 10L5 6L10 1L14 5Z" />
    <path d="M9 6L11 8" />
  </>
);
function symbol(title: string) {
  const name = title.toLowerCase().normalize('NFC');
  if (/zahnspange/.test(name))
    return (
      <>
        {tooth}
        <path d="M3 10H21" />
        <path fill="#92bbef" d="M7 8H10V12H7ZM14 8H17V12H14Z" />
      </>
    );
  if (/zähne|zaehne|zahnputz/.test(name))
    return (
      <>
        {brush}
        {/abend|nacht/.test(name) ? (
          <path fill="#9985ee" d="M21 19A6 6 0 0 1 15 13A5 5 0 1 0 21 19Z" />
        ) : (
          <circle cx="18" cy="17" r="4" fill="#ffbf35" />
        )}
      </>
    );
  if (/beziehen|bettwäsche/.test(name))
    return (
      <>
        <rect x="4" y="2" width="16" height="20" rx="3" fill="#88cbef" />
        <rect x="7" y="4" width="10" height="5" rx="2" fill="white" />
        <path fill="#ffb5a3" d="M4 10H20V19Q20 22 17 22H7Q4 22 4 19Z" />
        <path d="M4 14H20" />
      </>
    );
  if (/bett/.test(name))
    return (
      <>
        <path fill="white" d="M3 9Q3 5 9 7V12H3Z" />
        <path fill="#8bbaf3" d="M9 8H18Q22 8 22 12V16H2V12H9Z" />
        <path d="M2 5V19M22 15V19" />
      </>
    );
  if (/windel/.test(name))
    return (
      <>
        <path fill="white" d="M2 5H22Q22 20 12 20Q2 20 2 5Z" />
        <path d="M3 11Q10 11 10 19M21 11Q14 11 14 19" />
        <path fill="#89d9de" d="M2 5H22V9H2Z" />
      </>
    );
  if (/brotdose|brotbox/.test(name))
    return (
      <>
        <rect x="2" y="6" width="20" height="14" rx="4" fill="#ffb04e" />
        <path d="M2 12H22M8 6V3H16V6" />
        <rect x="9" y="10" width="6" height="5" rx="1" fill="white" />
      </>
    );
  if (/ranzen|rucksack/.test(name))
    return (
      <>
        <path d="M9 6V2H15V6" />
        <rect x="4" y="5" width="16" height="17" rx="5" fill="#fa857b" />
        <rect x="7" y="13" width="10" height="6" rx="2" fill="#ffcf73" />
        <path d="M10 9H14" />
      </>
    );
  if (/hausaufgaben/.test(name))
    return (
      <>
        <path fill="#fffdf3" d="M2 5Q7 3 12 6Q17 3 22 5V20Q17 18 12 21Q7 18 2 20Z" />
        <path d="M12 6V21M5 9H9M5 13H9M15 9H19M15 13H19" stroke="#4476a2" />
      </>
    );
  if (/wäsche|waesche/.test(name))
    return <path fill="#60cdb4" d="M9 3Q12 9 15 3L22 7L20 12L17 11V21H7V11L4 12L2 7Z" />;
  if (/müll|muell/.test(name))
    return (
      <>
        <path fill="#9ab4c9" d="M5 6H19L17 22H7Z" />
        <path d="M3 6H21M9 6V2H15V6M10 10V18M14 10V18" />
      </>
    );
  if (/geschirr|spülmaschine/.test(name))
    return (
      <>
        <rect x="3" y="2" width="18" height="20" rx="2" fill="#96d7ec" />
        <path d="M3 7H21M15 4.5H17" />
        <circle cx="12" cy="15" r="5" fill="white" />
        <path d="M5 17H19" />
      </>
    );
  if (/geige|violine/.test(name))
    return (
      <g transform="rotate(36 12 12)">
        <path fill="#ec9851" d="M12 8C4 6 11 12 8 14C2 18 8 22 12 22S22 18 16 14C13 12 20 6 12 8Z" />
        <path d="M12 2V16M10 3H14M10 16H14M20 2V19" />
      </g>
    );
  if (/harfe/.test(name))
    return (
      <>
        <path fill="#ffca63" d="M2 3Q9 9 20 3L18 21H13Z" />
        <path d="M10 6V14M14 6V19M18 5V20M12 21H21" />
      </>
    );
  if (/zimmer|aufräumen|saugen/.test(name))
    return (
      <>
        <path d="M20 2L11 13" strokeWidth="3" />
        <path fill="#ffcc5e" d="M2 16L10 11L14 14L11 22Z" />
        <path d="M6 18L9 15M9 20L11 17" />
      </>
    );
  return (
    <>
      <rect x="4" y="3" width="16" height="19" rx="3" fill="white" />
      <path d="M9 3H15" strokeWidth="4" />
      <path d="M8 13L11 16L17 9" stroke="#208269" strokeWidth="2.5" />
    </>
  );
}

export function TaskIcon({ title, size = 22 }: { title: string; size?: number }) {
  return (
    <svg
      aria-hidden="true"
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="#34384a"
      strokeWidth="1.55"
      strokeLinecap="round"
      strokeLinejoin="round"
      className="inline-block shrink-0 align-middle"
    >
      {symbol(title)}
    </svg>
  );
}
