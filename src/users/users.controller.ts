import { Body, Controller, Get, Param, Patch, Post } from '@nestjs/common';
import { ZodValidationPipe } from '../common/zod-validation.pipe.js';
import {
  createUserSchema,
  updateUserSchema,
  userIdParamsSchema,
  type CreateUserBody,
  type UpdateUserBody,
} from './users.schemas.js';
import { UsersService } from './users.service.js';

@Controller('users')
export class UsersController {
  constructor(private readonly users: UsersService) {}

  @Post()
  async create(
    @Body(new ZodValidationPipe(createUserSchema)) body: CreateUserBody,
  ) {
    return { data: await this.users.create(body) };
  }

  @Get(':userId')
  async get(
    @Param(new ZodValidationPipe(userIdParamsSchema))
    params: {
      userId: string;
    },
  ) {
    return { data: await this.users.get(params.userId) };
  }

  @Patch(':userId')
  async update(
    @Param(new ZodValidationPipe(userIdParamsSchema))
    params: { userId: string },
    @Body(new ZodValidationPipe(updateUserSchema)) body: UpdateUserBody,
  ) {
    return { data: await this.users.update(params.userId, body) };
  }
}
