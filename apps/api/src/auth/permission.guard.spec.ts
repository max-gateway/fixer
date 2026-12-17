import { Reflector } from '@nestjs/core';
import { describe, expect, it } from 'vitest';
import { PermissionGuard } from './permission.guard.js';
import { RequirePermission } from './permissions.js';

class Controller {
  @RequirePermission('fiscal.manage')
  protected() {}
  open() {}
}

function run(method: 'protected' | 'open', user: unknown) {
  const guard = new PermissionGuard(new Reflector());
  const ctx = {
    getHandler: () => Controller.prototype[method],
    getClass: () => Controller,
    switchToHttp: () => ({ getRequest: () => ({ user }) }),
  };
  return () => guard.canActivate(ctx as never);
}

describe('PermissionGuard (permissões calculadas pelo control plane)', () => {
  it('rota sem @RequirePermission passa', () => {
    expect(run('open', { id: 'u1', permissions: [] })()).toBe(true);
  });

  it('com a permissão no acesso da pessoa nesta conta, passa', () => {
    expect(run('protected', { id: 'u1', permissions: ['fiscal.manage'] })()).toBe(true);
  });

  it('falha fechado: sem a permissão, sem lista ou sem usuário, 403', () => {
    expect(run('protected', { id: 'u1', permissions: ['fiscal.verify'] })).toThrow(expect.objectContaining({ status: 403 }));
    expect(run('protected', { id: 'u1' })).toThrow(expect.objectContaining({ status: 403 }));
    expect(run('protected', undefined)).toThrow(expect.objectContaining({ status: 403 }));
  });
});
