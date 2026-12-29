interface Mailbox {
  request(email: string): Promise<number>;
  messages(email: string): Promise<readonly { id: string; recipient: string; created: number }[]>;
  exchange(id: string): Promise<void>;
}

export async function login(email: string, mail: Mailbox) {
  const sent = await mail.request(email);
  for (let attempt = 0; attempt < 20; attempt++) {
    const hits = (await mail.messages(email)).filter(
      (message) => message.recipient === email && message.created >= sent,
    );
    if (hits.length > 1) throw new Error("More than one sign-in message");
    if (hits[0]) return mail.exchange(hits[0].id);
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  throw new Error("No fresh sign-in message");
}
