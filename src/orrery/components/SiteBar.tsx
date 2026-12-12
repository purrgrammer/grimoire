import type { Verification } from "../types";

export interface SiteBarProps {
  address: string;
  publisher: string;
  verification?: Verification;
}

const VERIFICATION_WORDS: Record<Verification, (publisher: string) => string> =
  {
    checked: (publisher) => `Published by ${publisher}`,
    checking: () => "Checking who published this",
    failed: () => "Couldn't check who published this",
  };

/**
 * The bar above a site. A site runs on its own address, so the address is
 * the first thing shown, inside the same ring that marks a site on Home,
 * with who published it next to it.
 */
export function SiteBar({
  address,
  publisher,
  verification = "checked",
}: SiteBarProps) {
  return (
    <div className="tal-sitebar" data-verification={verification}>
      <span className="tal-sitebar__address">{address}</span>
      <span className="tal-caption">
        {VERIFICATION_WORDS[verification](publisher)}
      </span>
    </div>
  );
}
