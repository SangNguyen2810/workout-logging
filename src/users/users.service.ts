import { Injectable } from '@nestjs/common';
import { MESSAGES } from '../common/api-messages.js';
import { ConflictError, NotFoundError } from '../common/errors.js';
import { pgErrorCode, UNIQUE_VIOLATION } from '../database/pg-errors.js';
import { UsersRepository, type UserRow } from './users.repository.js';
import type { CreateUserBody, UpdateUserBody } from './users.schemas.js';

export type { UserRow };

export type UserView = {
  id: string;
  name: string | null;
  timezone: string;
  createdAt: string;
  updatedAt: string;
};

function toView(row: UserRow): UserView {
  return {
    id: row.id,
    name: row.name,
    timezone: row.timezone,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

@Injectable()
export class UsersService {
  constructor(private readonly repository: UsersRepository) {}

  /** Two concurrent creates of one id: the primary key lets one win and the other gets a conflict. */
  async create(body: CreateUserBody): Promise<UserView> {
    try {
      return toView(await this.repository.insert(body));
    } catch (error) {
      if (pgErrorCode(error) === UNIQUE_VIOLATION)
        throw new ConflictError(MESSAGES.users.ALREADY_EXISTS);
      throw error;
    }
  }

  async get(id: string): Promise<UserView> {
    return toView(await this.requireUser(id));
  }

  async update(id: string, body: UpdateUserBody): Promise<UserView> {
    const row = await this.repository.update(id, body);
    if (!row) throw new NotFoundError(MESSAGES.users.NOT_FOUND);
    return toView(row);
  }

  /** The user, for routes that need their timezone. Users are never created implicitly. */
  async requireUser(id: string): Promise<UserRow> {
    const row = await this.repository.findById(id);
    if (!row) throw new NotFoundError(MESSAGES.users.NOT_FOUND);
    return row;
  }
}
