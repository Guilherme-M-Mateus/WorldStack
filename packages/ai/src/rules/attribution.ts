// packages/ai/src/rules/attribution.ts
const SHORT: Record<string, string> = { 'srd-2014': 'SRD 5.1', 'srd-2024': 'SRD 5.2' };
export const shortName = (key: string, name: string) => SHORT[key] ?? name;
export const citation = (key: string, name: string, entry: string) => `${shortName(key, name)} · ${entry}`;

const FRACTIONS: Record<number, string> = { 0.125: '1/8', 0.25: '1/4', 0.5: '1/2' };
export const crText = (cr: number) => FRACTIONS[cr] ?? String(cr);

// Attribution statements the SRD licences ask for. Check them against the SRD PDFs before release.
const CC_BY: Record<string, string> = {
  'srd-2014':
    'This work includes material taken from the System Reference Document 5.1 ("SRD 5.1") by Wizards of the Coast LLC and available at https://dnd.wizards.com/resources/systems-reference-document. The SRD 5.1 is licensed under the Creative Commons Attribution 4.0 International License available at https://creativecommons.org/licenses/by/4.0/legalcode.',
  'srd-2024':
    'This work includes material from the System Reference Document 5.2 ("SRD 5.2") by Wizards of the Coast LLC, available at https://www.dndbeyond.com/srd. The SRD 5.2 is licensed under the Creative Commons Attribution 4.0 International License, available at https://creativecommons.org/licenses/by/4.0/legalcode.',
};

export function attribution(d: { key: string; name: string; publisher: string; licenses: string; permalink: string }): string {
  if (CC_BY[d.key]) return CC_BY[d.key]!;
  const licence = /OGL/i.test(d.licenses) ? 'Open Game License 1.0a content' : `Licensed under ${d.licenses}`;
  return `${d.name} by ${d.publisher}. ${licence}. ${d.permalink}`;
}
