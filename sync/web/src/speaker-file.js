/** As `conventions.py` reads it. A quoted word of JSON is one of YAML too. */
export function written({ marks, readings, said }) {
  const q = JSON.stringify;
  const lines = (name, all) => (all.length ? [`${name}:`, ...all.map((line) => `  ${line}`)] : []);
  return `${[
    '# How a speaker marks a script, for Seeker Sync.',
    ...lines(
      'marks',
      Object.entries(marks).map(([color, meaning]) => `${color}: ${meaning}`),
    ),
    ...lines(
      'readings',
      readings.map((form) => `- ${q(form)}`),
    ),
    ...lines(
      'said',
      said.map(([short, full]) => `${q(short)}: ${q(full)}`),
    ),
  ].join('\n')}\n`;
}
