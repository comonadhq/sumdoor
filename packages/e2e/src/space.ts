export interface User {
  id: string;
  email: string;
}

interface Spaces {
  createUser(): Promise<User>;
  prepare(user: User): Promise<string>;
  clearVault(space: string): Promise<void>;
  deleteUser(user: User): Promise<void>;
}

export async function withSpace(
  adapter: Spaces,
  run: (user: User, space: string) => Promise<void>,
) {
  const user = await adapter.createUser();
  try {
    const space = await adapter.prepare(user);
    try {
      await run(user, space);
    } finally {
      await adapter.clearVault(space);
    }
  } finally {
    await adapter.deleteUser(user);
  }
}
