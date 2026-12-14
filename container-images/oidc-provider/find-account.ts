import type { Account } from "oidc-provider";

export interface User {
  email: string;
  firstName: string;
  lastName: string;
  /** Whether the mock Google Directory API reports the user as in the 2FA group. */
  multifactor?: boolean;
}

export const createFindAccount = (userList: User[]) => {
  async function findAccount(_context: unknown, incomingEmail: string): Promise<Account | undefined> {
    const user = userList.find((u) => u.email === incomingEmail);
    if (!user) {
      console.log(`rejecting: user with email ${incomingEmail} not found`);
      return;
    }
    console.log(`user verified: ${user.email}`);
    return {
      accountId: user.email,
      async claims() {
        const { email, firstName, lastName } = user;
        return {
          accountId: email,
          sub: email,
          email: email,
          email_verified: true,
          given_name: firstName,
          family_name: lastName,
          name: [firstName, lastName].join(" "),
        };
      },
    };
  }
  return findAccount;
};
