import { ConflictException, HttpException, HttpStatus, Injectable, NotFoundException, ServiceUnavailableException } from '@nestjs/common';
import { ControlPlaneError, ControlPlaneParties, type PlatformParty } from '@max-gateway/directory-sync';
import { cnpjBase, isValidCnpj, normalizeCnpj } from '../fiscal-inbound/cnpj.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { TenantContext } from '../tenancy/tenant-context.js';
import { ControlPlaneConfig } from './control-plane.config.js';

/** O titular em nome de quem a oficina opera no fisco (NF-e de entrada, manifestação, custos, consultas na Receita). */
export interface FiscalParty {
  partyId: string;
  /** CNPJ canônico (14 posições, sem máscara). */
  cnpj: string;
  /** Razão social do titular, como está no control plane. */
  legalName: string;
  tradeName: string | null;
  status: 'active' | 'inactive';
}

const asFiscal = (p: PlatformParty): FiscalParty | null =>
  p.kind === 'company' && p.document ? { partyId: p.id, cnpj: p.document, legalName: p.name, tradeName: p.tradeName, status: p.status } : null;

/**
 * Titular fiscal da oficina (spec control-plane-contas-e-acesso §4.2 e F5.8): quem a conta representa perante o fisco é um TITULAR do control plane. O Fixer
 * guarda só a ESCOLHA (`TenantFiscalSettings.partyId`) e lê documento e razão social do control plane quando precisa (cache curto do `ControlPlaneParties`,
 * esquecido no evento `organization.parties.changed.v1`). Sem cópia local do CNPJ: trocar o nome ou inativar o titular vale aqui sem sincronizar nada.
 *
 * Só titular EMPRESA (CNPJ) serve: NF-e de entrada, manifestação e certificado A1 são de pessoa jurídica. As regras do titular (documento único entre contas,
 * conta encerrada, documento válido) são do control plane: o erro dele chega com o mesmo status e código.
 */
@Injectable()
export class FiscalPartyService {
  private client: ControlPlaneParties | null = null;

  constructor(
    private readonly cfg: ControlPlaneConfig,
    private readonly prisma: PrismaService,
  ) {}

  /** Titulares EMPRESA ativos da conta, para a escolha na tela. */
  async options(): Promise<FiscalParty[]> {
    const orgId = TenantContext.require();
    const all = await this.cp((c) => c.list(orgId, { status: 'active' }));
    return all.map(asFiscal).filter((p): p is FiscalParty => p !== null);
  }

  /**
   * O titular escolhido, lido no control plane. `null` = nenhum escolhido, ou o escolhido não é mais da conta (o control plane responde 404): a oficina
   * escolhe de novo. Titular INATIVO continua valendo para ler o que já existe (notas, custos); escolher um titular exige que esteja ativo.
   */
  async current(): Promise<FiscalParty | null> {
    const orgId = TenantContext.require();
    const s = await this.prisma.tenantFiscalSettings.findUnique({ where: { orgId }, select: { partyId: true } });
    if (!s?.partyId) return null;
    const party = await this.cp((c) => c.get(orgId, s.partyId!));
    return party ? asFiscal(party) : null;
  }

  /** O titular escolhido, ou 409 `fiscal_party_required` (a tela leva a pessoa à escolha). */
  async require(): Promise<FiscalParty> {
    const p = await this.current();
    if (!p) throw new ConflictException({ statusCode: 409, error: 'fiscal_party_required', message: 'Escolha a empresa (titular da conta) em Cadastro da oficina antes de continuar' });
    return p;
  }

  /** Escolhe um titular EMPRESA ativo da conta. Trocar a raiz do CNPJ com certificado enviado exige remover o certificado antes (rejeição 593 da SEFAZ). */
  async select(partyId: string): Promise<FiscalParty> {
    const orgId = TenantContext.require();
    const party = await this.cp((c) => c.get(orgId, partyId));
    if (!party) throw new NotFoundException({ statusCode: 404, error: 'party_not_found', message: 'Titular inexistente nesta conta' });
    const fiscal = asFiscal(party);
    if (!fiscal) throw new HttpException({ statusCode: 422, error: 'party_not_company', message: 'O titular fiscal da oficina precisa ser uma empresa (CNPJ)' }, HttpStatus.UNPROCESSABLE_ENTITY);
    if (fiscal.status !== 'active') throw new HttpException({ statusCode: 422, error: 'party_inactive', message: 'Este titular está inativo na conta' }, HttpStatus.UNPROCESSABLE_ENTITY);
    await this.assertRootChangeAllowed(fiscal.cnpj);
    await this.prisma.tenantFiscalSettings.upsert({ where: { orgId }, create: { orgId, partyId: fiscal.partyId }, update: { partyId: fiscal.partyId } });
    return fiscal;
  }

  /**
   * Cadastro guiado pelo certificado: usa o titular da conta com este CNPJ ou, se a conta ainda não o tem, cadastra-o no control plane com a razão social da
   * Receita, e o escolhe. Sem razão social (consulta de CNPJ fora do ar) não cadastra titular novo: 503 para tentar de novo, nunca um nome inventado.
   */
  async bindDocument(rawCnpj: string, legalName: string | undefined): Promise<FiscalParty> {
    const cnpj = normalizeCnpj(rawCnpj);
    if (!isValidCnpj(cnpj)) throw new HttpException({ statusCode: 400, error: 'invalid_cnpj', message: 'CNPJ inválido' }, HttpStatus.BAD_REQUEST);
    const orgId = TenantContext.require();
    const all = await this.cp((c) => c.list(orgId));
    const same = all.find((p) => p.kind === 'company' && p.document === cnpj);
    if (same) return this.select(same.id);
    if (!legalName) throw new ServiceUnavailableException({ statusCode: 503, error: 'legal_name_unavailable', message: 'Não foi possível consultar a razão social do CNPJ agora. Tente de novo em instantes.' });
    await this.assertRootChangeAllowed(cnpj);
    const created = await this.cp((c) => c.create(orgId, { kind: 'company', document: cnpj, name: legalName }));
    return this.select(created.id);
  }

  /** Esquece o que foi lido da conta (evento `organization.parties.changed.v1`). */
  invalidate(orgId?: string): void {
    this.client?.invalidate(orgId);
  }

  private async assertRootChangeAllowed(cnpj: string): Promise<void> {
    const prev = await this.current().catch(() => null);
    if (!prev || cnpjBase(prev.cnpj) === cnpjBase(cnpj)) return;
    if ((await this.prisma.fiscalCredential.count()) > 0) {
      throw new ConflictException({ statusCode: 409, error: 'credential_bound', message: 'Remova o certificado antes de trocar a empresa (outra raiz de CNPJ)' });
    }
  }

  private async cp<T>(fn: (c: ControlPlaneParties) => Promise<T>): Promise<T> {
    if (!this.client) {
      if (!this.cfg.url || !this.cfg.apiKey) throw unavailable('control plane não configurado (CONTROL_PLANE_URL, CONTROL_PLANE_API_KEY)');
      this.client = new ControlPlaneParties({ baseUrl: this.cfg.url, apiKey: this.cfg.apiKey });
    }
    try {
      return await fn(this.client);
    } catch (err) {
      if (!(err instanceof ControlPlaneError)) throw err;
      // 4xx de regra do control plane (documento de outra conta, conta encerrada, documento inválido) chega à tela; chave recusada e falha são indisponibilidade.
      const s = err.status;
      if (s && s >= 400 && s < 500 && s !== 401 && s !== 403) throw new HttpException({ statusCode: s, error: err.code ?? `control_plane_${s}`, message: err.message }, s);
      throw unavailable(err.message);
    }
  }
}

const unavailable = (message: string) => new ServiceUnavailableException({ statusCode: 503, error: 'control_plane_unavailable', message });
