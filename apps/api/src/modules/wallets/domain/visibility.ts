/** Whose money a person may see: everyone's in the office, or only their own. */
export type MoneyView =
  | { readonly everyone: true }
  | { readonly everyone: false; readonly membershipId: string };

/** The member whose records to keep, or undefined for all of them. */
export function onlyMember(view: MoneyView): string | undefined {
  return view.everyone ? undefined : view.membershipId;
}
