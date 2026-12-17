import { describe, expect, it } from 'vitest';
import { isUuid, pickActiveOrg } from './org';

const A = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const B = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';

describe('pickActiveOrg', () => {
  it('uma oficina só: é ela, sem escolher (e o cookie é irrelevante)', () => {
    expect(pickActiveOrg([A])).toEqual({ active: A, needsChoice: false });
    expect(pickActiveOrg([A], B)).toEqual({ active: A, needsChoice: false });
  });
  it('sem oficinas (sem acesso, ou API fora): nada a enviar e nada a escolher', () => {
    expect(pickActiveOrg([])).toEqual({ active: null, needsChoice: false });
    expect(pickActiveOrg([], A)).toEqual({ active: null, needsChoice: false });
  });
  it('várias oficinas: usa a escolhida se ela ainda vale; senão exige escolher', () => {
    expect(pickActiveOrg([A, B], B)).toEqual({ active: B, needsChoice: false });
    expect(pickActiveOrg([A, B], B.toUpperCase())).toEqual({ active: B, needsChoice: false });
    expect(pickActiveOrg([A, B])).toEqual({ active: null, needsChoice: true });
    expect(pickActiveOrg([A, B], null)).toEqual({ active: null, needsChoice: true });
  });
  it('cookie com oficina que não é mais da pessoa (ou adulterado) não vale', () => {
    expect(pickActiveOrg([A, B], 'cccccccc-cccc-4ccc-8ccc-cccccccccccc')).toEqual({ active: null, needsChoice: true });
    expect(pickActiveOrg([A, B], '../../etc')).toEqual({ active: null, needsChoice: true });
  });
});

describe('isUuid', () => {
  it('só aceita UUID', () => {
    expect(isUuid(A)).toBe(true);
    expect(isUuid('abc')).toBe(false);
    expect(isUuid(undefined)).toBe(false);
  });
});
