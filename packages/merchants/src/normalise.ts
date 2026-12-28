const PROCESSOR =
  /^(?:(?:sq|tst|paypal|pp|crv|iz|zettle_?|sumup|stripe|shopify|google|uber|deliveroo) ?\* ?|sp (?:\* ?)?|apple\.com\/bill[ *]+)/i;
const MARKETPLACE = /^(?:amzn mktp|amazon mktplace)(?: [a-z]{2})?(?=[ *]|$)/i;
const REFERENCE = /(?: ?\* ?| ref(?:[.:] ?| ))(?:(?=[a-z0-9]*\d)[a-z0-9]{6,}|[a-f]{8,})$/i;
const BRANCH = /(?: ?#\d+| (?:store|no\.?) ?#?\d+| \d{3,}| (?=[a-f\d]*\d)[a-f\d]{8,})$/i;
const PLACE =
  /,? (?:(?:(?:dalston|soho),? )?london(?: gb| gbr| uk)?|new york(?: ny| us| usa)?|dublin(?: ie| irl)?|paris(?: fr)?|berlin(?: de)?|amsterdam(?: nl)?|madrid(?: es)?|rome(?: it)?|toronto(?: on| ca)?|gb|gbr|uk|usa|irl|ie)$/i;
const LEGAL_SUFFIX = /,? (?:ltd|limited|plc|llc|inc|gmbh|sarl|srl|bv)\.?$/i;

function stripFormatting(text: string): string {
  return text.replace(/\u200B/gu, " ").replace(/\p{Cf}/gu, "");
}

export function cleanText(text: string): string {
  return stripFormatting(text)
    .normalize("NFC")
    .replace(/[\p{Cc}\s]+/gu, " ")
    .trim();
}

export function matchingKey(text: string): string {
  return stripFormatting(text)
    .toLowerCase()
    .normalize("NFD")
    .replace(/(\p{Script=Latin})\p{M}+/gu, "$1")
    .normalize("NFC")
    .replace(/[^\p{L}\p{M}\p{N}]+/gu, " ")
    .trim();
}

const MAX_TIDY_PASSES = 8;

function tidy(text: string): string {
  let name = text;
  for (let pass = 0; pass < MAX_TIDY_PASSES; pass++) {
    const market = MARKETPLACE.exec(name)?.[0];
    if (market && name.replace(REFERENCE, "") === market) return "Amazon";
    const withoutProcessor = market
      ? name.slice(market.length).replace(/^[ *]+/, "")
      : name.replace(PROCESSOR, "");
    if (!withoutProcessor || withoutProcessor === name) break;
    if (/^uber ?\*/i.test(name)) {
      const service = stripDetails(withoutProcessor)
        .replace(/ help\.uber\.com$/i, "")
        .toLowerCase();
      if (service === "trip") return "Uber";
      if (service === "eats") return "Uber Eats";
    }
    name = withoutProcessor;
  }
  return stripDetails(name);
}

function stripDetails(text: string): string {
  let name = text;
  for (let pass = 0; pass < MAX_TIDY_PASSES; pass++) {
    const base = name.replace(REFERENCE, "");
    const withoutPlace = base.replace(PLACE, "");
    const shorter = (/(?:^| )(?:for|of|in|de|the)$/i.test(withoutPlace) ? base : withoutPlace)
      .replace(BRANCH, "")
      .replace(LEGAL_SUFFIX, "")
      .trim();
    if (!shorter || shorter === name) break;
    name = shorter;
  }

  return name;
}

export function normaliseDescriptor(rawDescriptor: string) {
  const tidyDescriptor = tidy(cleanText(rawDescriptor));
  return { rawDescriptor, tidyDescriptor, normalized: matchingKey(tidyDescriptor) };
}

export function monogram(text: string): string {
  const words =
    text.replace(/['’]s(?![\p{L}\p{M}\p{N}])/giu, "").match(/[\p{L}\p{N}][\p{L}\p{M}\p{N}]*/gu) ??
    [];
  return (
    words
      .slice(0, 2)
      .map(([initial]) => Array.from(initial?.toUpperCase() ?? "")[0] ?? "")
      .join("") || "?"
  );
}
