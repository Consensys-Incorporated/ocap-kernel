import { is } from '@metamask/superstruct';

import { AccountabilityExportStruct } from './record-struct.ts';
import type { AccountabilityExport } from './record-struct.ts';
import { canonicalJson, verifyKernelSignature } from './signing.ts';

/** How many records an export page holds unless its filter says. */
export const DEFAULT_EXPORT_PAGE_SIZE = 1000;

/**
 * A page's filter as every page of an export shares it: without the
 * `afterSeq` that places the page.
 *
 * @param page - The page.
 * @returns The filter's canonical JSON.
 */
const sharedFilter = (page: AccountabilityExport): string => {
  const { afterSeq: _, ...filter } = page.payload.filter;
  return canonicalJson(filter);
};

/**
 * Check an export, page by page: each signed by the kernel that signed the
 * first, in the same incarnation; each after the first naming the one
 * before it by its signature and selected by the same filter from where it
 * left off; and the last, and only the last, complete. A page set that
 * passes is as good as the one signature the kernel would have put over
 * the whole.
 *
 * @param pages - The pages, in order.
 * @returns Whether they are one export, whole.
 */
export async function verifyAccountabilityExport(
  pages: AccountabilityExport[],
): Promise<boolean> {
  let previous: AccountabilityExport | undefined;
  for (const page of pages) {
    if (
      !is(page, AccountabilityExportStruct) ||
      !(await verifyKernelSignature(page))
    ) {
      return false;
    }
    if (previous === undefined) {
      if (page.payload.previous !== null) {
        return false;
      }
    } else if (
      page.signer !== previous.signer ||
      page.incarnationId !== previous.incarnationId ||
      page.payload.previous !== previous.signature ||
      previous.payload.complete ||
      page.payload.filter.afterSeq !== previous.payload.records.at(-1)?.seq ||
      sharedFilter(page) !== sharedFilter(previous)
    ) {
      return false;
    }
    previous = page;
  }
  return previous?.payload.complete ?? false;
}
harden(verifyAccountabilityExport);
