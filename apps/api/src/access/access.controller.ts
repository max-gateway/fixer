import { Body, Controller, Delete, Get, HttpCode, Param, Patch, Post, Put } from '@nestjs/common';
import { CurrentUser, type AuthUser } from '../auth/auth.decorators.js';
import { RequirePermission } from '../auth/permissions.js';
import { parse } from '../common/parse.js';
import { CreateRoleSchema, IdParam, InviteSchema, SetRolesSchema, UpdateRoleSchema } from './access.schemas.js';
import { AccessService } from './access.service.js';

/**
 * Acessos da oficina (`:userId` e `:id` = ids do control plane). Leitura com `access.read`, mudanças com `access.manage`; quem decide as regras é o control plane.
 */
@Controller('access')
export class AccessController {
  constructor(private readonly access: AccessService) {}

  /** Sem permissão exigida: cada usuário pode saber o que ele mesmo pode fazer. */
  @Get('me')
  me(@CurrentUser() user: AuthUser) {
    return this.access.me(user);
  }

  @Get('catalog')
  @RequirePermission('access.read')
  catalog() {
    return this.access.catalog();
  }

  @Get('roles')
  @RequirePermission('access.read')
  roles() {
    return this.access.roles();
  }

  @Post('roles')
  @RequirePermission('access.manage')
  createRole(@Body() body: unknown) {
    return this.access.createRole(parse(CreateRoleSchema, body));
  }

  @Patch('roles/:id')
  @RequirePermission('access.manage')
  updateRole(@Param('id') id: string, @Body() body: unknown) {
    return this.access.updateRole(parse(IdParam, id), parse(UpdateRoleSchema, body));
  }

  @Delete('roles/:id')
  @RequirePermission('access.manage')
  deleteRole(@Param('id') id: string) {
    return this.access.deleteRole(parse(IdParam, id));
  }

  @Get('members')
  @RequirePermission('access.read')
  members(@CurrentUser() user: AuthUser) {
    return this.access.members(user);
  }

  @Post('members')
  @RequirePermission('access.manage')
  invite(@Body() body: unknown) {
    return this.access.invite(parse(InviteSchema, body));
  }

  @Put('members/:userId/roles')
  @RequirePermission('access.manage')
  setRoles(@Param('userId') userId: string, @Body() body: unknown) {
    return this.access.setRoles(parse(IdParam, userId), parse(SetRolesSchema, body).roleIds);
  }

  /** Volta ao padrão do papel da conta (sem atribuição própria no Fixer). */
  @Delete('members/:userId/roles')
  @RequirePermission('access.manage')
  resetRoles(@Param('userId') userId: string) {
    return this.access.resetRoles(parse(IdParam, userId));
  }

  @Post('members/:userId/deactivate')
  @HttpCode(200)
  @RequirePermission('access.manage')
  deactivate(@Param('userId') userId: string) {
    return this.access.deactivate(parse(IdParam, userId));
  }

  @Post('members/:userId/reactivate')
  @HttpCode(200)
  @RequirePermission('access.manage')
  reactivate(@Param('userId') userId: string) {
    return this.access.reactivate(parse(IdParam, userId));
  }
}
