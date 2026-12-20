import { Inject, Injectable } from '@nestjs/common';
import { eq, sql } from 'drizzle-orm';
import { DRIZZLE, type Db } from '../database/database.module.js';
import { users } from '../database/schema.js';
import type { CreateUserBody, UpdateUserBody } from './users.schemas.js';

export type UserRow = typeof users.$inferSelect;

@Injectable()
export class UsersRepository {
  constructor(@Inject(DRIZZLE) private readonly db: Db) {}

  async insert(body: CreateUserBody): Promise<UserRow> {
    const [row] = await this.db.insert(users).values(body).returning();
    return row;
  }

  async findById(id: string): Promise<UserRow | null> {
    const [row] = await this.db.select().from(users).where(eq(users.id, id));
    return row ?? null;
  }

  async update(id: string, body: UpdateUserBody): Promise<UserRow | null> {
    const [row] = await this.db
      .update(users)
      .set({ ...body, updatedAt: sql`now()` })
      .where(eq(users.id, id))
      .returning();
    return row ?? null;
  }
}
