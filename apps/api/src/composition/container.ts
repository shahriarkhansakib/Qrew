import type { Pool } from 'pg';
import {
  type AppDatabase,
  createDatabase,
  DrizzleAuditRepository,
  DrizzleUnitOfWork,
} from '../db/client.js';
import type {
  AuthUserLookupPort,
  PasswordHasherPort,
  SessionResolverPort,
} from '../modules/authn/index.js';
import { asUserId } from '../modules/authn/index.js';
import { BetterAuthAccountCredentials } from '../modules/authn/infrastructure/account-credentials.js';
import {
  type BetterAuthInstance,
  BetterAuthPasswordHasher,
  BetterAuthSessionResolver,
  createBetterAuth,
} from '../modules/authn/infrastructure/better-auth.js';
import { DrizzleAuthUserDirectory } from '../modules/authn/infrastructure/user-directory-repository.js';
import {
  type ActorSessionResolverPort,
  AuthorizationEngine,
  type AuthorizationEnginePort,
  type AuthzRepositoryPort,
  asOfficeId,
  asTenantId,
  CreateCustomRoleUseCase,
  DeleteCustomRoleUseCase,
  GetAccessSnapshotUseCase,
  ListOfficeAuditLogsUseCase,
  ListOfficeRolesUseCase,
  ListPermissionsUseCase,
  ListPlatformAuditLogsUseCase,
  ListTenantAuditLogsUseCase,
  ListTenantRolesUseCase,
  UpdateCustomRoleUseCase,
} from '../modules/authz/index.js';
import { DrizzleAuthzRepository } from '../modules/authz/infrastructure/authz-repository.js';
import {
  AddVariantUseCase,
  AdjustStockUseCase,
  ArchiveCustomerUseCase,
  ArchiveProductUseCase,
  ArchiveVariantUseCase,
  AuthenticateStorefrontUseCase,
  CancelOrderUseCase,
  ConfirmProductImageUseCase,
  CreateCustomerUseCase,
  CreateFieldDefinitionUseCase,
  CreateOrderUseCase,
  CreateProductUseCase,
  DeleteProductImageUseCase,
  GetCommerceAnalyticsUseCase,
  GetCustomerUseCase,
  GetOfficeSettingsUseCase,
  GetOfficeSummaryUseCase,
  GetOrderUseCase,
  GetPlatformOfficeCurrencyUseCase,
  GetProductUseCase,
  GetStorefrontCatalogUseCase,
  GetStorefrontProductUseCase,
  ListCustomersUseCase,
  ListFieldDefinitionsUseCase,
  ListLowStockUseCase,
  ListOfficeModulesUseCase,
  ListOrdersUseCase,
  ListProductsUseCase,
  ListStockMovementsUseCase,
  ListStorefrontProductsUseCase,
  ManageStorefrontChannelsUseCase,
  ReceiveStockUseCase,
  ReleaseExpiredCodHoldsUseCase,
  ReorderProductImagesUseCase,
  RequestImageUploadUseCase,
  RetireFieldDefinitionUseCase,
  StockService,
  type StoreDirectoryPort,
  StorefrontCheckoutUseCase,
  type StorefrontUseCaseDeps,
  type TurnstileVerifierPort,
  UpdateCustomerUseCase,
  UpdateFieldDefinitionUseCase,
  UpdateOfficeCurrencyUseCase,
  UpdateOrderStatusUseCase,
  UpdateProductImageUseCase,
  UpdateProductUseCase,
  UpdateVariantUseCase,
} from '../modules/commerce/index.js';
import { DrizzleCommerceAnalyticsRepository } from '../modules/commerce/infrastructure/analytics-repository.js';
import { DrizzleFieldDefinitionRepository } from '../modules/commerce/infrastructure/commerce-repository.js';
import { DrizzleCustomerRepository } from '../modules/commerce/infrastructure/customer-repository.js';
import { DrizzleOfficeSettingsRepository } from '../modules/commerce/infrastructure/office-settings-repository.js';
import { DrizzleOrderRepository } from '../modules/commerce/infrastructure/order-repository.js';
import { DrizzleProductImageRepository } from '../modules/commerce/infrastructure/product-image-repository.js';
import { DrizzleProductRepository } from '../modules/commerce/infrastructure/product-repository.js';
import { DrizzleStockRepository } from '../modules/commerce/infrastructure/stock-repository.js';
import {
  DrizzleStorefrontCatalogue,
  DrizzleStorefrontChannelRepository,
} from '../modules/commerce/infrastructure/storefront-repository.js';
import { DrizzleCommerceSummaryRepository } from '../modules/commerce/infrastructure/summary-repository.js';
import { CloudflareTurnstileVerifier } from '../modules/commerce/infrastructure/turnstile-verifier.js';
import {
  ArchiveFileUseCase,
  CancelFileUseCase,
  CompleteFileUseCase,
  CreateFileStageUseCase,
  CreateFileUseCase,
  DrizzleFilesRepository,
  GetFileUseCase,
  GetFileWorkflowUseCase,
  ListFileHistoryUseCase,
  ListFilesUseCase,
  MoveFileStageUseCase,
  ReorderFileStagesUseCase,
  ReplaceFileStageTransitionsUseCase,
  RetireFileStageUseCase,
  SetStageRequiredFieldsUseCase,
  UpdateFileStageUseCase,
  UpdateFileUseCase,
} from '../modules/files/index.js';
import {
  AdjustLedgerUseCase,
  ArchivePaymentMethodUseCase,
  type ClientDirectoryPort,
  CreatePaymentMethodUseCase,
  DrizzleLedgerRepository,
  DrizzlePaymentMethodRepository,
  GetClientLedgerUseCase,
  GetFinanceSummaryUseCase,
  GetPaymentGroupTotalsUseCase,
  LedgerService,
  ListBalancesUseCase,
  ListPaymentMethodsUseCase,
  ListPaymentsUseCase,
  RecordPaymentUseCase,
  RenamePaymentMethodUseCase,
  ReorderPaymentMethodsUseCase,
  VoidPaymentUseCase,
} from '../modules/finances/index.js';
import { DrizzleIdempotencyRepository, IdempotentWrites } from '../modules/idempotency/index.js';
import {
  ApplyTemplateUpgradeUseCase,
  CreateInvoiceRevisionUseCase,
  CreateInvoiceUseCase,
  DrizzleInvoiceRepository,
  DrizzleInvoiceTemplatesRepository,
  DrizzlePublishedTemplateReader,
  ExportInvoicePdfUseCase,
  GetInvoiceRevisionUseCase,
  GetInvoiceUseCase,
  GetTemplateUpgradeUseCase,
  InvoiceSeriesService,
  type InvoicesRouterDeps,
  InvoiceTemplatesService,
  IssueInvoiceUseCase,
  ListInvoiceRevisionsUseCase,
  ListInvoicesUseCase,
  PdfmakeInvoiceRenderer,
  PreviewInvoiceRevisionUseCase,
  PreviewInvoiceUseCase,
  UpdateInvoiceUseCase,
  VoidInvoiceUseCase,
} from '../modules/invoices/index.js';
import { DrizzleNumberingCounterRepository, NumberingService } from '../modules/numbering/index.js';
import {
  BootstrapSuperAdminUseCase,
  CreateSubscriptionPlanUseCase,
  DeleteSubscriptionPlanUseCase,
  DrizzleSubscriptionPlansRepository,
  GetPlatformSummaryUseCase,
  GetSubscriptionPlanUseCase,
  ListPlatformAdminsUseCase,
  ListPlatformTenantOfficesUseCase,
  ListPlatformTenantsUseCase,
  ListSubscriptionPlansUseCase,
  ListSubscriptionPlanTenantsUseCase,
  ProvisionPlatformAdminUseCase,
  ResetSubscriptionPlansUseCase,
  UpdatePlatformAdminStatusUseCase,
  UpdatePlatformSecuritySettingsUseCase,
  UpdatePlatformTenantStatusUseCase,
  UpdateSubscriptionPlanUseCase,
} from '../modules/platform-admin/index.js';
import {
  AcceptTenantInvitationUseCase,
  ActiveClientOrigins,
  AddTenantMemberToOfficeUseCase,
  AssignOfficeMemberUseCase,
  AssignOfficeOwnerUseCase,
  AttachMemberCustomRoleUseCase,
  AttachOfficeMemberCustomRoleUseCase,
  ClientDomainService,
  CreateInvitationUseCase,
  CreateOfficeInvitationUseCase,
  CreateOfficeUseCase,
  CreateTenantUseCase,
  DeleteMemberPermanentlyUseCase,
  DetachMemberCustomRoleUseCase,
  DetachOfficeMemberCustomRoleUseCase,
  type DomainProbePort,
  GetEffectiveOfficeLabelsUseCase,
  GetOfficeDetailUseCase,
  GetOfficeModuleConfigUseCase,
  GetPlatformOfficeModuleConfigUseCase,
  GetPlatformOfficeModulesUseCase,
  GetPlatformTenantModulesUseCase,
  GetTenantInterfaceLabelsUseCase,
  GetTenantLabelsUseCase,
  GetTenantPortalSummaryUseCase,
  GetTenantSummaryUseCase,
  ListAccessibleOfficesUseCase,
  ListAssignableOfficeRolesUseCase,
  ListInvitationsUseCase,
  ListOfficeInvitationsUseCase,
  ListOfficeMembersUseCase,
  ListOfficesUseCase,
  ListTenantMembersUseCase,
  ListUserTenantsUseCase,
  MemberLoginUseCase,
  MemberLogoutUseCase,
  PreviewTenantInvitationUseCase,
  RequestMemberPasswordResetUseCase,
  ResetMemberPasswordUseCase,
  ResolveTenantPortalAccessContextUseCase,
  RevokeInvitationUseCase,
  RevokeOfficeInvitationUseCase,
  StartMemberSessionUseCase,
  TransferOfficeOwnershipUseCase,
  TransferTenantOwnershipUseCase,
  UpdateMemberRoleUseCase,
  UpdateMemberStatusUseCase,
  UpdateOfficeAssignmentUseCase,
  UpdateOfficeModuleConfigUseCase,
  UpdateOfficeUseCase,
  UpdatePlatformOfficeModuleConfigUseCase,
  UpdatePlatformOfficeModulesUseCase,
  UpdatePlatformTenantModulesUseCase,
  UpdateTenantLabelsUseCase,
  VerifyMemberTwoFactorUseCase,
} from '../modules/tenancy/index.js';
import { DrizzleClientDomainRepository } from '../modules/tenancy/infrastructure/client-domain-repository.js';
import { DnsHttpsDomainProbe } from '../modules/tenancy/infrastructure/domain-probe.js';
import { CompositeActorSessionResolver } from '../modules/tenancy/infrastructure/member-session.js';
import { DrizzleModuleConfigRepository } from '../modules/tenancy/infrastructure/module-config-repository.js';
import { DrizzleOfficeModuleRepository } from '../modules/tenancy/infrastructure/office-module-repository.js';
import { DrizzleTenancyRepository } from '../modules/tenancy/infrastructure/tenancy-repository.js';
import {
  AdjustWalletUseCase,
  ApproveRequisitionUseCase,
  ArchiveExpenseCategoryUseCase,
  ConfirmReceiptUseCase,
  CreateExpenseCategoryUseCase,
  CreateExpenseUseCase,
  CreateRequisitionUseCase,
  CreateWalletUseCase,
  DeleteReceiptUseCase,
  DisburseRequisitionUseCase,
  GetExpenseGroupTotalsUseCase,
  GetExpenseTotalsUseCase,
  GetReceiptLinkUseCase,
  GetRequisitionGroupTotalsUseCase,
  GetWalletStatementUseCase,
  GetWalletUseCase,
  ListExpenseCategoriesUseCase,
  ListExpensesUseCase,
  ListReceiptsUseCase,
  ListRequisitionsUseCase,
  ListWalletsUseCase,
  RejectRequisitionUseCase,
  RequestReceiptUploadUseCase,
  SettleWalletUseCase,
  UpdateExpenseCategoryUseCase,
  VoidExpenseUseCase,
  WalletLedger,
} from '../modules/wallets/index.js';
import { DrizzleExpenseRepository } from '../modules/wallets/infrastructure/expense-repository.js';
import { DrizzleReceiptRepository } from '../modules/wallets/infrastructure/receipt-repository.js';
import { DrizzleWalletRepository } from '../modules/wallets/infrastructure/wallet-repository.js';
import { BackgroundTasks } from '../shared/background-tasks.js';
import { RemoveOldRecords } from '../shared/data-retention.js';
import { createEmailPort, type EmailOutboundPort } from '../shared/email-port.js';
import type { AppEnv } from '../shared/env.js';
import { createNoopErrorTracker, type ErrorTracker } from '../shared/error-tracker.js';
import { type AppLogger, createLogger } from '../shared/logger.js';
import {
  createObjectStorage,
  createPrivateObjectStorage,
  type ObjectStoragePort,
  type PrivateObjectStoragePort,
} from '../shared/object-storage-port.js';
import { DrizzleOfficeCurrencyRelabelAdapter } from './office-currency-relabel-adapter.js';
import { DrizzleOldRecordsAdapter } from './old-records-adapter.js';

export interface ContainerOverrides {
  readonly emailPort?: EmailOutboundPort;
  /** `null` runs without object storage, as an unset `R2_*` does. */
  readonly objectStorage?: ObjectStoragePort | null;
  /** `null` runs without private storage, as an unset `R2_PRIVATE_BUCKET` does. */
  readonly privateStorage?: PrivateObjectStoragePort | null;
  readonly enableRateLimit?: boolean;
  /** Tests only: injectable clock for in-memory rate limiters. */
  readonly rateLimitNow?: () => number;
  readonly defaultRequirePlatformMfa?: boolean;
  readonly turnstile?: TurnstileVerifierPort;
  readonly errorTracker?: ErrorTracker;
  /** Tests only: replaces the DNS and HTTPS check behind `domains check`. */
  readonly domainProbe?: DomainProbePort;
  /**
   * Tests only: a cheap hasher so integration tests do not spend most of their time on scrypt.
   * Production and the CLIs never pass it and keep Better Auth's scrypt.
   */
  readonly passwordHasher?: PasswordHasherPort;
}

export interface AppContainer {
  readonly env: AppEnv;
  readonly enableRateLimit: boolean;
  readonly rateLimitNow?: () => number;
  readonly logger: AppLogger;
  readonly errorTracker: ErrorTracker;
  readonly pool: Pool;
  readonly db: AppDatabase;
  readonly emailPort: EmailOutboundPort;
  readonly auth: BetterAuthInstance;
  readonly sessionResolver: SessionResolverPort;
  readonly actorSessionResolver: ActorSessionResolverPort;
  readonly passwordHasher: PasswordHasherPort;
  readonly clientDomains: ClientDomainService;
  readonly clientOrigins: ActiveClientOrigins;
  readonly userDirectory: AuthUserLookupPort;
  readonly authzRepo: AuthzRepositoryPort;
  readonly authorizationEngine: AuthorizationEnginePort;
  readonly tenancyRepo: DrizzleTenancyRepository;
  readonly subscriptionPlansRepo: DrizzleSubscriptionPlansRepository;
  readonly bootstrapSuperAdmin: BootstrapSuperAdminUseCase;
  readonly getPlatformSummary: GetPlatformSummaryUseCase;
  readonly provisionPlatformAdmin: ProvisionPlatformAdminUseCase;
  readonly listPlatformAdmins: ListPlatformAdminsUseCase;
  readonly updatePlatformAdminStatus: UpdatePlatformAdminStatusUseCase;
  readonly listPlatformTenants: ListPlatformTenantsUseCase;
  readonly listPlatformTenantOffices: ListPlatformTenantOfficesUseCase;
  readonly updatePlatformTenantStatus: UpdatePlatformTenantStatusUseCase;
  readonly updatePlatformSecuritySettings: UpdatePlatformSecuritySettingsUseCase;
  readonly getAccessSnapshot: GetAccessSnapshotUseCase;
  readonly listPermissions: ListPermissionsUseCase;
  readonly listTenantRoles: ListTenantRolesUseCase;
  readonly listOfficeRoles: ListOfficeRolesUseCase;
  readonly createCustomRole: CreateCustomRoleUseCase;
  readonly updateCustomRole: UpdateCustomRoleUseCase;
  readonly deleteCustomRole: DeleteCustomRoleUseCase;
  readonly listTenantAuditLogs: ListTenantAuditLogsUseCase;
  readonly listOfficeAuditLogs: ListOfficeAuditLogsUseCase;
  readonly listPlatformAuditLogs: ListPlatformAuditLogsUseCase;
  readonly listSubscriptionPlans: ListSubscriptionPlansUseCase;
  readonly getSubscriptionPlan: GetSubscriptionPlanUseCase;
  readonly listSubscriptionPlanTenants: ListSubscriptionPlanTenantsUseCase;
  readonly createSubscriptionPlan: CreateSubscriptionPlanUseCase;
  readonly updateSubscriptionPlan: UpdateSubscriptionPlanUseCase;
  readonly deleteSubscriptionPlan: DeleteSubscriptionPlanUseCase;
  readonly resetSubscriptionPlans: ResetSubscriptionPlansUseCase;
  readonly createTenant: CreateTenantUseCase;
  readonly listUserTenants: ListUserTenantsUseCase;
  readonly getTenantSummary: GetTenantSummaryUseCase;
  readonly createOffice: CreateOfficeUseCase;
  readonly listOffices: ListOfficesUseCase;
  readonly listAccessibleOffices: ListAccessibleOfficesUseCase;
  readonly getOfficeDetail: GetOfficeDetailUseCase;
  readonly updateOffice: UpdateOfficeUseCase;
  readonly addTenantMemberToOffice: AddTenantMemberToOfficeUseCase;
  readonly listAssignableOfficeRoles: ListAssignableOfficeRolesUseCase;
  readonly transferOfficeOwnership: TransferOfficeOwnershipUseCase;
  readonly assignOfficeOwner: AssignOfficeOwnerUseCase;
  readonly createInvitation: CreateInvitationUseCase;
  readonly listInvitations: ListInvitationsUseCase;
  readonly revokeInvitation: RevokeInvitationUseCase;
  readonly createOfficeInvitation: CreateOfficeInvitationUseCase;
  readonly listOfficeInvitations: ListOfficeInvitationsUseCase;
  readonly revokeOfficeInvitation: RevokeOfficeInvitationUseCase;
  readonly getTenantPortalSummary: GetTenantPortalSummaryUseCase;
  readonly previewTenantInvitation: PreviewTenantInvitationUseCase;
  readonly acceptTenantInvitation: AcceptTenantInvitationUseCase;
  readonly memberLogin: MemberLoginUseCase;
  readonly verifyMemberTwoFactor: VerifyMemberTwoFactorUseCase;
  readonly memberLogout: MemberLogoutUseCase;
  readonly requestMemberPasswordReset: RequestMemberPasswordResetUseCase;
  readonly resetMemberPassword: ResetMemberPasswordUseCase;
  readonly resolvePortalAccessContext: ResolveTenantPortalAccessContextUseCase;
  readonly listTenantMembers: ListTenantMembersUseCase;
  readonly updateMemberRole: UpdateMemberRoleUseCase;
  readonly updateMemberStatus: UpdateMemberStatusUseCase;
  readonly deleteMemberPermanently: DeleteMemberPermanentlyUseCase;
  readonly attachMemberCustomRole: AttachMemberCustomRoleUseCase;
  readonly detachMemberCustomRole: DetachMemberCustomRoleUseCase;
  readonly transferOwnership: TransferTenantOwnershipUseCase;
  readonly assignOfficeMember: AssignOfficeMemberUseCase;
  readonly listOfficeMembers: ListOfficeMembersUseCase;
  readonly updateOfficeAssignment: UpdateOfficeAssignmentUseCase;
  readonly attachOfficeCustomRole: AttachOfficeMemberCustomRoleUseCase;
  readonly detachOfficeCustomRole: DetachOfficeMemberCustomRoleUseCase;
  readonly officeModuleRepo: DrizzleOfficeModuleRepository;
  readonly moduleConfigRepo: DrizzleModuleConfigRepository;
  readonly numbering: NumberingService;
  readonly getPlatformTenantModules: GetPlatformTenantModulesUseCase;
  readonly updatePlatformTenantModules: UpdatePlatformTenantModulesUseCase;
  readonly getPlatformOfficeModules: GetPlatformOfficeModulesUseCase;
  readonly updatePlatformOfficeModules: UpdatePlatformOfficeModulesUseCase;
  readonly getOfficeModuleConfig: GetOfficeModuleConfigUseCase;
  readonly updateOfficeModuleConfig: UpdateOfficeModuleConfigUseCase;
  readonly getPlatformOfficeModuleConfig: GetPlatformOfficeModuleConfigUseCase;
  readonly updatePlatformOfficeModuleConfig: UpdatePlatformOfficeModuleConfigUseCase;
  readonly getTenantLabels: GetTenantLabelsUseCase;
  readonly updateTenantLabels: UpdateTenantLabelsUseCase;
  readonly getEffectiveOfficeLabels: GetEffectiveOfficeLabelsUseCase;
  readonly getTenantInterfaceLabels: GetTenantInterfaceLabelsUseCase;
  readonly getCommerceAnalytics: GetCommerceAnalyticsUseCase;
  readonly getOfficeSummary: GetOfficeSummaryUseCase;
  readonly listOfficeModules: ListOfficeModulesUseCase;
  readonly listFieldDefinitions: ListFieldDefinitionsUseCase;
  readonly createFieldDefinition: CreateFieldDefinitionUseCase;
  readonly updateFieldDefinition: UpdateFieldDefinitionUseCase;
  readonly retireFieldDefinition: RetireFieldDefinitionUseCase;
  readonly getOfficeSettings: GetOfficeSettingsUseCase;
  readonly getPlatformOfficeCurrency: GetPlatformOfficeCurrencyUseCase;
  readonly updateOfficeCurrency: UpdateOfficeCurrencyUseCase;
  readonly listCustomers: ListCustomersUseCase;
  readonly getCustomer: GetCustomerUseCase;
  readonly createCustomer: CreateCustomerUseCase;
  readonly updateCustomer: UpdateCustomerUseCase;
  readonly archiveCustomer: ArchiveCustomerUseCase;
  readonly listProducts: ListProductsUseCase;
  readonly getProduct: GetProductUseCase;
  readonly listOrders: ListOrdersUseCase;
  readonly getOrder: GetOrderUseCase;
  readonly createOrder: CreateOrderUseCase;
  readonly updateOrderStatus: UpdateOrderStatusUseCase;
  readonly cancelOrder: CancelOrderUseCase;
  readonly releaseExpiredCodHolds: ReleaseExpiredCodHoldsUseCase;
  readonly removeOldRecords: RemoveOldRecords;
  readonly ledgerService: LedgerService;
  readonly getClientLedger: GetClientLedgerUseCase;
  readonly recordPayment: RecordPaymentUseCase;
  readonly voidPayment: VoidPaymentUseCase;
  readonly adjustLedger: AdjustLedgerUseCase;
  readonly listBalances: ListBalancesUseCase;
  readonly listPayments: ListPaymentsUseCase;
  readonly getPaymentGroupTotals: GetPaymentGroupTotalsUseCase;
  readonly getFinanceSummary: GetFinanceSummaryUseCase;
  readonly listPaymentMethods: ListPaymentMethodsUseCase;
  readonly createPaymentMethod: CreatePaymentMethodUseCase;
  readonly renamePaymentMethod: RenamePaymentMethodUseCase;
  readonly archivePaymentMethod: ArchivePaymentMethodUseCase;
  readonly reorderPaymentMethods: ReorderPaymentMethodsUseCase;
  readonly adjustStock: AdjustStockUseCase;
  readonly receiveStock: ReceiveStockUseCase;
  readonly listStockMovements: ListStockMovementsUseCase;
  readonly listLowStock: ListLowStockUseCase;
  readonly createProduct: CreateProductUseCase;
  readonly updateProduct: UpdateProductUseCase;
  readonly archiveProduct: ArchiveProductUseCase;
  readonly requestImageUpload: RequestImageUploadUseCase;
  readonly confirmProductImage: ConfirmProductImageUseCase;
  readonly reorderProductImages: ReorderProductImagesUseCase;
  readonly updateProductImage: UpdateProductImageUseCase;
  readonly deleteProductImage: DeleteProductImageUseCase;
  readonly getFileWorkflow: GetFileWorkflowUseCase;
  readonly createFileStage: CreateFileStageUseCase;
  readonly updateFileStage: UpdateFileStageUseCase;
  readonly reorderFileStages: ReorderFileStagesUseCase;
  readonly retireFileStage: RetireFileStageUseCase;
  readonly replaceFileStageTransitions: ReplaceFileStageTransitionsUseCase;
  readonly setFileStageRequiredFields: SetStageRequiredFieldsUseCase;
  readonly invoiceTemplates: InvoiceTemplatesService;
  readonly invoiceSeries: InvoiceSeriesService;
  readonly listFiles: ListFilesUseCase;
  readonly getFile: GetFileUseCase;
  readonly createFile: CreateFileUseCase;
  readonly updateFile: UpdateFileUseCase;
  readonly moveFileStage: MoveFileStageUseCase;
  readonly completeFile: CompleteFileUseCase;
  readonly cancelFile: CancelFileUseCase;
  readonly archiveFile: ArchiveFileUseCase;
  readonly listFileHistory: ListFileHistoryUseCase;
  readonly invoices: Omit<
    InvoicesRouterDeps,
    'actorSessionResolver' | 'authorizationEngine' | 'officeModuleRepo'
  >;
  readonly wallets: {
    readonly createWallet: CreateWalletUseCase;
    readonly listWallets: ListWalletsUseCase;
    readonly getWallet: GetWalletUseCase;
    readonly getWalletStatement: GetWalletStatementUseCase;
    readonly settleWallet: SettleWalletUseCase;
    readonly adjustWallet: AdjustWalletUseCase;
    readonly createRequisition: CreateRequisitionUseCase;
    readonly listRequisitions: ListRequisitionsUseCase;
    readonly getRequisitionGroupTotals: GetRequisitionGroupTotalsUseCase;
    readonly approveRequisition: ApproveRequisitionUseCase;
    readonly rejectRequisition: RejectRequisitionUseCase;
    readonly disburseRequisition: DisburseRequisitionUseCase;
  };
  readonly receipts: {
    readonly requestUpload: RequestReceiptUploadUseCase;
    readonly confirmReceipt: ConfirmReceiptUseCase;
    readonly listReceipts: ListReceiptsUseCase;
    readonly getReceiptLink: GetReceiptLinkUseCase;
    readonly deleteReceipt: DeleteReceiptUseCase;
  };
  readonly expenses: {
    readonly createCategory: CreateExpenseCategoryUseCase;
    readonly listCategories: ListExpenseCategoriesUseCase;
    readonly updateCategory: UpdateExpenseCategoryUseCase;
    readonly archiveCategory: ArchiveExpenseCategoryUseCase;
    readonly createExpense: CreateExpenseUseCase;
    readonly listExpenses: ListExpensesUseCase;
    readonly voidExpense: VoidExpenseUseCase;
    readonly getExpenseTotals: GetExpenseTotalsUseCase;
    readonly getExpenseGroupTotals: GetExpenseGroupTotalsUseCase;
  };
  readonly addVariant: AddVariantUseCase;
  readonly updateVariant: UpdateVariantUseCase;
  readonly archiveVariant: ArchiveVariantUseCase;
  readonly authenticateStorefront: AuthenticateStorefrontUseCase;
  readonly getStorefrontCatalog: GetStorefrontCatalogUseCase;
  readonly listStorefrontProducts: ListStorefrontProductsUseCase;
  readonly getStorefrontProduct: GetStorefrontProductUseCase;
  readonly storefrontCheckout: StorefrontCheckoutUseCase;
  readonly manageStorefrontChannels: ManageStorefrontChannelsUseCase;
  /** Work still running after its request was answered; `close` waits for it, up to 10 seconds. */
  readonly backgroundTasks: BackgroundTasks;
  close(): Promise<void>;
}

/** Enough for a normal send; a mail server that stalls longer loses that one mail. */
const SHUTDOWN_DRAIN_MS = 10_000;

export function createContainer(env: AppEnv, overrides: ContainerOverrides = {}): AppContainer {
  const logger = createLogger(env);
  const errorTracker = overrides.errorTracker ?? createNoopErrorTracker();
  const backgroundTasks = new BackgroundTasks(logger, errorTracker);
  const { pool, db } = createDatabase(env.DATABASE_URL, (error) => {
    // Code and type only: pg can attach the whole client, connection settings included.
    const { code } = error as { code?: string };
    logger.error({ type: error.name, code }, 'database_idle_connection_lost');
  });
  const unitOfWork = new DrizzleUnitOfWork(db);
  const auditLog = new DrizzleAuditRepository(db);

  const emailPort = overrides.emailPort ?? createEmailPort(env);

  const clientDomainRepo = new DrizzleClientDomainRepository(db);
  const clientOrigins = new ActiveClientOrigins(clientDomainRepo);

  const auth = createBetterAuth({
    isClientOrigin: (origin) => clientOrigins.isActiveOrigin(origin),
    db,
    env,
    emailPort,
    logger,
    enableRateLimit: overrides.enableRateLimit,
    passwordHasher: overrides.passwordHasher,
    onAccountProfileChanged: ({ userId, name, email }) =>
      tenancyRepo.syncMembershipProfile(asUserId(userId), { name, email }),
    onAccountPasswordChanged: async (userId) => {
      await tenancyRepo.deleteMemberSessionsForUser(asUserId(userId));
      await tenancyRepo.expireMemberPasswordResetsForUser(asUserId(userId));
    },
  });

  const sessionResolver = new BetterAuthSessionResolver(auth);
  const passwordHasher = overrides.passwordHasher ?? new BetterAuthPasswordHasher();
  const userDirectory = new DrizzleAuthUserDirectory(db);
  const authzRepo = new DrizzleAuthzRepository(db);
  const tenancyRepo = new DrizzleTenancyRepository(db);
  const actorSessionResolver = new CompositeActorSessionResolver(
    sessionResolver,
    tenancyRepo,
    authzRepo,
  );
  const accountCredentials = new BetterAuthAccountCredentials(auth, db);

  const officeModuleRepo = new DrizzleOfficeModuleRepository(db);
  const clientDomains = new ClientDomainService({
    domains: clientDomainRepo,
    tenants: tenancyRepo,
    probe: overrides.domainProbe ?? new DnsHttpsDomainProbe(env.CLIENT_DOMAIN_CNAME_TARGETS),
    origins: clientOrigins,
    unitOfWork,
    auditLog,
    webPublicOrigin: env.WEB_PUBLIC_ORIGIN,
    reservedHostnames: [env.WEB_PUBLIC_ORIGIN, env.API_INTERNAL_URL, env.BETTER_AUTH_URL].map(
      (url) => new URL(url).hostname,
    ),
  });

  const defaultRequirePlatformMfa =
    overrides.defaultRequirePlatformMfa ?? env.NODE_ENV !== 'development';

  const authorizationEngine = new AuthorizationEngine(authzRepo, tenancyRepo, {
    defaultRequirePlatformMfa,
    officeModuleLookup: officeModuleRepo,
  });

  const bootstrapSuperAdmin = new BootstrapSuperAdminUseCase(
    userDirectory,
    authzRepo,
    tenancyRepo,
    unitOfWork,
    auditLog,
  );
  const provisionPlatformAdmin = new ProvisionPlatformAdminUseCase(
    userDirectory,
    authzRepo,
    tenancyRepo,
    unitOfWork,
    auditLog,
  );
  const listPlatformAdmins = new ListPlatformAdminsUseCase(authzRepo, userDirectory);
  const updatePlatformAdminStatus = new UpdatePlatformAdminStatusUseCase(
    authzRepo,
    unitOfWork,
    auditLog,
  );
  const listPlatformTenants = new ListPlatformTenantsUseCase(tenancyRepo, authzRepo);
  const listPlatformTenantOffices = new ListPlatformTenantOfficesUseCase(tenancyRepo);
  const getPlatformSummary = new GetPlatformSummaryUseCase(tenancyRepo);
  const updatePlatformTenantStatus = new UpdatePlatformTenantStatusUseCase(
    tenancyRepo,
    unitOfWork,
    auditLog,
  );
  const updatePlatformSecuritySettings = new UpdatePlatformSecuritySettingsUseCase(
    authzRepo,
    unitOfWork,
    auditLog,
    defaultRequirePlatformMfa,
  );

  const subscriptionPlansRepo = new DrizzleSubscriptionPlansRepository(db);
  const listSubscriptionPlans = new ListSubscriptionPlansUseCase(
    subscriptionPlansRepo,
    tenancyRepo,
  );
  const getSubscriptionPlan = new GetSubscriptionPlanUseCase(subscriptionPlansRepo, tenancyRepo);
  const listSubscriptionPlanTenants = new ListSubscriptionPlanTenantsUseCase(
    subscriptionPlansRepo,
    tenancyRepo,
    authzRepo,
  );
  const createSubscriptionPlan = new CreateSubscriptionPlanUseCase(
    subscriptionPlansRepo,
    unitOfWork,
    auditLog,
  );
  const updateSubscriptionPlan = new UpdateSubscriptionPlanUseCase(
    subscriptionPlansRepo,
    tenancyRepo,
    unitOfWork,
    auditLog,
  );
  const deleteSubscriptionPlan = new DeleteSubscriptionPlanUseCase(
    subscriptionPlansRepo,
    tenancyRepo,
    unitOfWork,
    auditLog,
  );
  const resetSubscriptionPlans = new ResetSubscriptionPlansUseCase(
    subscriptionPlansRepo,
    tenancyRepo,
    unitOfWork,
    auditLog,
  );

  const officeSettingsRepo = new DrizzleOfficeSettingsRepository(db);
  const moduleConfigRepo = new DrizzleModuleConfigRepository(db);
  const getPlatformTenantModules = new GetPlatformTenantModulesUseCase(officeModuleRepo);
  const updatePlatformTenantModules = new UpdatePlatformTenantModulesUseCase(
    officeModuleRepo,
    unitOfWork,
    auditLog,
  );
  const getPlatformOfficeModules = new GetPlatformOfficeModulesUseCase(officeModuleRepo);
  const updatePlatformOfficeModules = new UpdatePlatformOfficeModulesUseCase(
    officeModuleRepo,
    unitOfWork,
    auditLog,
  );
  const getOfficeModuleConfig = new GetOfficeModuleConfigUseCase(
    officeModuleRepo,
    moduleConfigRepo,
  );
  const updateOfficeModuleConfig = new UpdateOfficeModuleConfigUseCase(
    officeModuleRepo,
    moduleConfigRepo,
    unitOfWork,
    auditLog,
  );
  const getPlatformOfficeModuleConfig = new GetPlatformOfficeModuleConfigUseCase(
    officeModuleRepo,
    moduleConfigRepo,
  );
  const updatePlatformOfficeModuleConfig = new UpdatePlatformOfficeModuleConfigUseCase(
    officeModuleRepo,
    moduleConfigRepo,
    unitOfWork,
    auditLog,
  );
  const getTenantLabels = new GetTenantLabelsUseCase(officeModuleRepo, moduleConfigRepo);
  const updateTenantLabels = new UpdateTenantLabelsUseCase(
    officeModuleRepo,
    moduleConfigRepo,
    unitOfWork,
    auditLog,
  );
  const getEffectiveOfficeLabels = new GetEffectiveOfficeLabelsUseCase(
    moduleConfigRepo,
    authorizationEngine,
    tenancyRepo,
  );
  const getTenantInterfaceLabels = new GetTenantInterfaceLabelsUseCase(
    moduleConfigRepo,
    authorizationEngine,
    tenancyRepo,
  );
  const fieldDefinitionRepo = new DrizzleFieldDefinitionRepository(db);
  const commerceSummaryRepo = new DrizzleCommerceSummaryRepository(db);
  const getOfficeSummary = new GetOfficeSummaryUseCase(
    commerceSummaryRepo,
    authzRepo,
    authorizationEngine,
    tenancyRepo,
  );
  const listOfficeModules = new ListOfficeModulesUseCase(officeModuleRepo);
  const listFieldDefinitions = new ListFieldDefinitionsUseCase(
    fieldDefinitionRepo,
    officeModuleRepo,
  );
  const createFieldDefinition = new CreateFieldDefinitionUseCase(
    fieldDefinitionRepo,
    unitOfWork,
    auditLog,
    authorizationEngine,
    officeModuleRepo,
  );
  const updateFieldDefinition = new UpdateFieldDefinitionUseCase(
    fieldDefinitionRepo,
    unitOfWork,
    auditLog,
    authorizationEngine,
    officeModuleRepo,
  );
  const retireFieldDefinition = new RetireFieldDefinitionUseCase(
    fieldDefinitionRepo,
    unitOfWork,
    auditLog,
    authorizationEngine,
    officeModuleRepo,
  );

  const productRepo = new DrizzleProductRepository(db);
  const stockRepo = new DrizzleStockRepository(db);
  const stockService = new StockService(stockRepo);
  const objectStorage =
    overrides.objectStorage === undefined ? createObjectStorage(env) : overrides.objectStorage;
  const productImageRepo = new DrizzleProductImageRepository(db);
  const productDeps = {
    products: productRepo,
    images: productImageRepo,
    storage: objectStorage,
    fieldDefinitions: fieldDefinitionRepo,
    moduleConfig: moduleConfigRepo,
    stock: stockService,
    unitOfWork,
    auditLog,
  };
  const stockDeps = { ...productDeps, ledger: stockRepo };
  const adjustStock = new AdjustStockUseCase(stockDeps);
  const receiveStock = new ReceiveStockUseCase(stockDeps);
  const listStockMovements = new ListStockMovementsUseCase(stockDeps);
  const listLowStock = new ListLowStockUseCase(stockDeps);
  const listProducts = new ListProductsUseCase(productDeps);
  const getProduct = new GetProductUseCase(productDeps);
  const createProduct = new CreateProductUseCase(productDeps);
  const updateProduct = new UpdateProductUseCase(productDeps);
  const archiveProduct = new ArchiveProductUseCase(productDeps);
  const addVariant = new AddVariantUseCase(productDeps);
  const updateVariant = new UpdateVariantUseCase(productDeps);
  const archiveVariant = new ArchiveVariantUseCase(productDeps);
  const imageDeps = { ...productDeps, logger };
  const requestImageUpload = new RequestImageUploadUseCase(imageDeps);
  const confirmProductImage = new ConfirmProductImageUseCase(imageDeps);
  const reorderProductImages = new ReorderProductImagesUseCase(imageDeps);
  const updateProductImage = new UpdateProductImageUseCase(imageDeps);
  const deleteProductImage = new DeleteProductImageUseCase(imageDeps);

  const idempotentWrites = new IdempotentWrites(unitOfWork, new DrizzleIdempotencyRepository(db));
  const numberingService = new NumberingService(new DrizzleNumberingCounterRepository(db));
  const filesRepo = new DrizzleFilesRepository(db);
  const walletRepo = new DrizzleWalletRepository(db);
  const expenseRepo = new DrizzleExpenseRepository(db);
  const walletLedger = new WalletLedger(walletRepo);
  const walletDeps = {
    idempotentWrites,
    access: authorizationEngine,
    wallets: walletRepo,
    ledger: walletLedger,
    files: filesRepo,
    currencies: officeSettingsRepo,
    unitOfWork,
    auditLog,
    moduleConfig: moduleConfigRepo,
    numbering: numberingService,
  };
  const expenseDeps = { ...walletDeps, expenses: expenseRepo };
  const walletUseCases = {
    createWallet: new CreateWalletUseCase(walletDeps),
    listWallets: new ListWalletsUseCase(walletDeps),
    getWallet: new GetWalletUseCase(walletDeps),
    getWalletStatement: new GetWalletStatementUseCase(walletDeps),
    settleWallet: new SettleWalletUseCase(walletDeps),
    adjustWallet: new AdjustWalletUseCase(walletDeps),
    createRequisition: new CreateRequisitionUseCase(walletDeps),
    listRequisitions: new ListRequisitionsUseCase(walletDeps),
    getRequisitionGroupTotals: new GetRequisitionGroupTotalsUseCase(walletDeps),
    approveRequisition: new ApproveRequisitionUseCase(walletDeps),
    rejectRequisition: new RejectRequisitionUseCase(walletDeps),
    disburseRequisition: new DisburseRequisitionUseCase(walletDeps),
  };
  const expenseUseCases = {
    createCategory: new CreateExpenseCategoryUseCase(expenseDeps),
    listCategories: new ListExpenseCategoriesUseCase(expenseDeps),
    updateCategory: new UpdateExpenseCategoryUseCase(expenseDeps),
    archiveCategory: new ArchiveExpenseCategoryUseCase(expenseDeps),
    createExpense: new CreateExpenseUseCase(expenseDeps),
    listExpenses: new ListExpensesUseCase(expenseDeps),
    voidExpense: new VoidExpenseUseCase(expenseDeps),
    getExpenseTotals: new GetExpenseTotalsUseCase(expenseDeps),
    getExpenseGroupTotals: new GetExpenseGroupTotalsUseCase(expenseDeps),
  };
  const receiptDeps = {
    access: authorizationEngine,
    wallets: walletRepo,
    expenses: expenseRepo,
    receipts: new DrizzleReceiptRepository(db),
    storage:
      overrides.privateStorage === undefined
        ? createPrivateObjectStorage(env)
        : overrides.privateStorage,
    unitOfWork,
    auditLog,
    logger,
  };
  const receiptUseCases = {
    requestUpload: new RequestReceiptUploadUseCase(receiptDeps),
    confirmReceipt: new ConfirmReceiptUseCase(receiptDeps),
    listReceipts: new ListReceiptsUseCase(receiptDeps),
    getReceiptLink: new GetReceiptLinkUseCase(receiptDeps),
    deleteReceipt: new DeleteReceiptUseCase(receiptDeps),
  };
  const orderRepo = new DrizzleOrderRepository(db);
  const customerRepo = new DrizzleCustomerRepository(db);
  const ledgerRepo = new DrizzleLedgerRepository(db);
  const ledgerService = new LedgerService(ledgerRepo, officeSettingsRepo);
  const invoiceDeps = {
    invoices: new DrizzleInvoiceRepository(db),
    templates: new DrizzlePublishedTemplateReader(db),
    customers: customerRepo,
    officeSettings: officeSettingsRepo,
    numbering: numberingService,
    offices: tenancyRepo,
    authorizationEngine,
    files: filesRepo,
    expenses: expenseRepo,
    renderer: new PdfmakeInvoiceRenderer(),
    ledgerService,
    unitOfWork,
    auditLog,
  };
  const invoiceUseCases = {
    invoiceKinds: invoiceDeps.invoices,
    listInvoices: new ListInvoicesUseCase(invoiceDeps),
    getInvoice: new GetInvoiceUseCase(invoiceDeps),
    createInvoice: new CreateInvoiceUseCase(invoiceDeps),
    updateInvoice: new UpdateInvoiceUseCase(invoiceDeps),
    previewInvoice: new PreviewInvoiceUseCase(invoiceDeps),
    getTemplateUpgrade: new GetTemplateUpgradeUseCase(invoiceDeps),
    applyTemplateUpgrade: new ApplyTemplateUpgradeUseCase(invoiceDeps),
    issueInvoice: new IssueInvoiceUseCase(invoiceDeps),
    voidInvoice: new VoidInvoiceUseCase(invoiceDeps),
    previewRevision: new PreviewInvoiceRevisionUseCase(invoiceDeps),
    createRevision: new CreateInvoiceRevisionUseCase(invoiceDeps),
    listRevisions: new ListInvoiceRevisionsUseCase(invoiceDeps),
    getRevision: new GetInvoiceRevisionUseCase(invoiceDeps),
    exportPdf: new ExportInvoicePdfUseCase(invoiceDeps),
  };
  const clientDirectory: ClientDirectoryPort = {
    lockClient: async (office, clientId, tx) =>
      customerRepo.findCustomer(
        { tenantId: asTenantId(office.tenantId), officeId: asOfficeId(office.officeId) },
        clientId,
        tx,
      ),
    clientExists: async (office, clientId) =>
      (await customerRepo.findCustomer(
        { tenantId: asTenantId(office.tenantId), officeId: asOfficeId(office.officeId) },
        clientId,
      )) !== null,
  };
  const paymentMethodRepo = new DrizzlePaymentMethodRepository(db);
  const ledgerDeps = {
    idempotentWrites,
    ledger: ledgerRepo,
    ledgerService,
    clients: clientDirectory,
    methods: paymentMethodRepo,
    files: filesRepo,
    currencies: officeSettingsRepo,
    unitOfWork,
    auditLog,
    moduleConfig: moduleConfigRepo,
    numbering: numberingService,
  };
  const getClientLedger = new GetClientLedgerUseCase(ledgerDeps);
  const recordPayment = new RecordPaymentUseCase(ledgerDeps);
  const voidPayment = new VoidPaymentUseCase(ledgerDeps);
  const listBalances = new ListBalancesUseCase(ledgerDeps);
  const listPayments = new ListPaymentsUseCase(ledgerDeps);
  const getPaymentGroupTotals = new GetPaymentGroupTotalsUseCase(ledgerDeps);
  const getFinanceSummary = new GetFinanceSummaryUseCase(ledgerDeps);
  const methodDeps = { methods: paymentMethodRepo, unitOfWork, auditLog };
  const listPaymentMethods = new ListPaymentMethodsUseCase(methodDeps);
  const createPaymentMethod = new CreatePaymentMethodUseCase(methodDeps);
  const renamePaymentMethod = new RenamePaymentMethodUseCase(methodDeps);
  const archivePaymentMethod = new ArchivePaymentMethodUseCase(methodDeps);
  const reorderPaymentMethods = new ReorderPaymentMethodsUseCase(methodDeps);
  const adjustLedger = new AdjustLedgerUseCase(ledgerDeps);
  const orderDeps = {
    idempotentWrites,
    orders: orderRepo,
    customers: customerRepo,
    stock: stockService,
    officeSettings: officeSettingsRepo,
    moduleConfig: moduleConfigRepo,
    numbering: numberingService,
    unitOfWork,
    auditLog,
  };
  const listOrders = new ListOrdersUseCase(orderDeps);
  const getOrder = new GetOrderUseCase(orderDeps);
  const createOrder = new CreateOrderUseCase(orderDeps);
  const updateOrderStatus = new UpdateOrderStatusUseCase(orderDeps);
  const cancelOrder = new CancelOrderUseCase(orderDeps);
  const releaseExpiredCodHolds = new ReleaseExpiredCodHoldsUseCase({
    orders: orderRepo,
    stock: stockService,
    unitOfWork,
    auditLog,
    expiryHours: env.STOREFRONT_COD_HOLD_EXPIRY_HOURS,
    logger,
  });

  const removeOldRecords = new RemoveOldRecords(new DrizzleOldRecordsAdapter(db), logger);

  const customerDeps = {
    customers: customerRepo,
    orders: orderRepo,
    fieldDefinitions: fieldDefinitionRepo,
    unitOfWork,
    auditLog,
  };
  const getOfficeSettings = new GetOfficeSettingsUseCase(
    officeSettingsRepo,
    authorizationEngine,
    tenancyRepo,
  );
  const officeCurrencyRelabelAdapter = new DrizzleOfficeCurrencyRelabelAdapter(db);
  const getPlatformOfficeCurrency = new GetPlatformOfficeCurrencyUseCase(
    officeModuleRepo,
    officeSettingsRepo,
  );
  const updateOfficeCurrency = new UpdateOfficeCurrencyUseCase(
    officeModuleRepo,
    officeSettingsRepo,
    officeCurrencyRelabelAdapter,
    unitOfWork,
    auditLog,
  );
  const analyticsRepo = new DrizzleCommerceAnalyticsRepository(db);
  const getCommerceAnalytics = new GetCommerceAnalyticsUseCase(analyticsRepo);
  const listCustomers = new ListCustomersUseCase(customerDeps);
  const getCustomer = new GetCustomerUseCase(customerDeps);
  const createCustomer = new CreateCustomerUseCase(customerDeps);
  const updateCustomer = new UpdateCustomerUseCase(customerDeps);
  const archiveCustomer = new ArchiveCustomerUseCase(customerDeps);

  const fileStageDeps = {
    files: filesRepo,
    fieldDefinitions: fieldDefinitionRepo,
    unitOfWork,
    auditLog,
  };
  const getFileWorkflow = new GetFileWorkflowUseCase(filesRepo);
  const createFileStage = new CreateFileStageUseCase(fileStageDeps);
  const updateFileStage = new UpdateFileStageUseCase(fileStageDeps);
  const reorderFileStages = new ReorderFileStagesUseCase(fileStageDeps);
  const retireFileStage = new RetireFileStageUseCase(fileStageDeps);
  const replaceFileStageTransitions = new ReplaceFileStageTransitionsUseCase(fileStageDeps);
  const setFileStageRequiredFields = new SetStageRequiredFieldsUseCase(fileStageDeps);

  const filesDeps = {
    files: filesRepo,
    customers: customerRepo,
    fieldDefinitions: fieldDefinitionRepo,
    moduleConfig: moduleConfigRepo,
    numbering: numberingService,
    unitOfWork,
    auditLog,
  };
  const invoiceTemplateDeps = {
    templates: new DrizzleInvoiceTemplatesRepository(db),
    numbering: numberingService,
    invoices: invoiceDeps.invoices,
    officeSettings: officeSettingsRepo,
    unitOfWork,
    auditLog,
  };
  const invoiceTemplates = new InvoiceTemplatesService(invoiceTemplateDeps);
  const invoiceSeries = new InvoiceSeriesService(invoiceTemplateDeps);
  const listFiles = new ListFilesUseCase(filesRepo, customerRepo);
  const getFile = new GetFileUseCase(filesRepo, customerRepo);
  const createFile = new CreateFileUseCase(filesDeps);
  const updateFile = new UpdateFileUseCase(filesDeps);
  const moveFileStage = new MoveFileStageUseCase(filesDeps);
  const completeFile = new CompleteFileUseCase(filesDeps);
  const cancelFile = new CancelFileUseCase(filesDeps);
  const archiveFile = new ArchiveFileUseCase(filesDeps);
  const listFileHistory = new ListFileHistoryUseCase(filesRepo);

  const storeDirectory: StoreDirectoryPort = {
    async findActiveStore(tenantId, officeId) {
      const tenant = await tenancyRepo.findTenantById(tenantId);
      const office = await tenancyRepo.findOfficeById(tenantId, officeId);
      return tenant?.status === 'active' && office?.status === 'active'
        ? { name: tenant.name }
        : null;
    },
  };
  const storefrontChannelRepo = new DrizzleStorefrontChannelRepository(db);
  const storefrontDeps: StorefrontUseCaseDeps = {
    images: productImageRepo,
    storage: objectStorage,
    channels: storefrontChannelRepo,
    catalogue: new DrizzleStorefrontCatalogue(db),
    stores: storeDirectory,
    modules: officeModuleRepo,
    fieldDefinitions: fieldDefinitionRepo,
    officeSettings: officeSettingsRepo,
    customers: customerRepo,
    createOrder,
    turnstile:
      overrides.turnstile ??
      new CloudflareTurnstileVerifier({
        secretKey: env.TURNSTILE_SECRET_KEY,
        required: env.NODE_ENV === 'production',
        logger,
      }),
    auditLog,
    recipients: {
      resolveNotificationTarget: async ({ tenantId, officeId, permission }) => {
        const [tenant, office, members] = await Promise.all([
          tenancyRepo.findTenantById(tenantId),
          tenancyRepo.findOfficeById(tenantId, officeId),
          tenancyRepo.listActiveOfficeMemberRoles(tenantId, officeId),
        ]);
        if (!tenant || !office || members.length === 0) return null;
        const rolesMap = await authzRepo.findRolesWithPermissionsByIds(
          members.flatMap((member) => member.roleIds),
        );
        const emails = new Set<string>();
        for (const member of members) {
          const permitted = member.roleIds.some((roleId) =>
            rolesMap.get(roleId)?.permissions.includes(permission),
          );
          if (permitted && member.email.trim()) {
            emails.add(member.email.trim().toLowerCase());
          }
        }
        return {
          tenantSlug: tenant.slug,
          officeSlug: office.slug,
          emails: [...emails],
        };
      },
    },
    emailPort,
    webPublicOrigin: env.WEB_PUBLIC_ORIGIN,
    logger,
  };
  const authenticateStorefront = new AuthenticateStorefrontUseCase(storefrontDeps);
  const getStorefrontCatalog = new GetStorefrontCatalogUseCase(storefrontDeps);
  const listStorefrontProducts = new ListStorefrontProductsUseCase(storefrontDeps);
  const getStorefrontProduct = new GetStorefrontProductUseCase(storefrontDeps);
  const storefrontCheckout = new StorefrontCheckoutUseCase(storefrontDeps);
  const manageStorefrontChannels = new ManageStorefrontChannelsUseCase({
    channels: storefrontChannelRepo,
    modules: officeModuleRepo,
    unitOfWork,
    auditLog,
  });

  const getAccessSnapshot = new GetAccessSnapshotUseCase(
    authzRepo,
    tenancyRepo,
    authorizationEngine,
    officeModuleRepo,
  );
  const listPermissions = new ListPermissionsUseCase(authzRepo);
  const listTenantRoles = new ListTenantRolesUseCase(authzRepo);
  const listOfficeRoles = new ListOfficeRolesUseCase(authzRepo, tenancyRepo);
  const createCustomRole = new CreateCustomRoleUseCase(
    authzRepo,
    tenancyRepo,
    tenancyRepo,
    unitOfWork,
    auditLog,
  );
  const updateCustomRole = new UpdateCustomRoleUseCase(
    authzRepo,
    tenancyRepo,
    tenancyRepo,
    unitOfWork,
    auditLog,
  );
  const deleteCustomRole = new DeleteCustomRoleUseCase(
    authzRepo,
    tenancyRepo,
    unitOfWork,
    auditLog,
  );
  const listTenantAuditLogs = new ListTenantAuditLogsUseCase(authzRepo, userDirectory);
  const listOfficeAuditLogs = new ListOfficeAuditLogsUseCase(authzRepo, userDirectory);
  const listPlatformAuditLogs = new ListPlatformAuditLogsUseCase(authzRepo, userDirectory);

  const createTenant = new CreateTenantUseCase(
    tenancyRepo,
    authzRepo,
    unitOfWork,
    auditLog,
    env.SELF_SERVICE_TENANTS_ENABLED,
  );
  const listUserTenants = new ListUserTenantsUseCase(tenancyRepo, authzRepo);
  const getTenantSummary = new GetTenantSummaryUseCase(
    tenancyRepo,
    authzRepo,
    authorizationEngine,
    tenancyRepo,
  );
  const createOffice = new CreateOfficeUseCase(
    tenancyRepo,
    unitOfWork,
    auditLog,
    officeSettingsRepo,
  );
  const listOffices = new ListOfficesUseCase(tenancyRepo);
  const listAccessibleOffices = new ListAccessibleOfficesUseCase(
    tenancyRepo,
    authzRepo,
    authorizationEngine,
    tenancyRepo,
  );
  const getOfficeDetail = new GetOfficeDetailUseCase(tenancyRepo, authzRepo, authorizationEngine);
  const assignOfficeOwner = new AssignOfficeOwnerUseCase(
    tenancyRepo,
    authzRepo,
    unitOfWork,
    auditLog,
  );
  const transferOfficeOwnership = new TransferOfficeOwnershipUseCase(
    tenancyRepo,
    authzRepo,
    unitOfWork,
    auditLog,
  );
  const listAssignableOfficeRoles = new ListAssignableOfficeRolesUseCase(tenancyRepo, authzRepo);
  const addTenantMemberToOffice = new AddTenantMemberToOfficeUseCase(
    tenancyRepo,
    authzRepo,
    unitOfWork,
    auditLog,
  );
  const updateOffice = new UpdateOfficeUseCase(tenancyRepo, unitOfWork, auditLog);
  const createInvitation = new CreateInvitationUseCase(
    tenancyRepo,
    authzRepo,
    tenancyRepo,
    unitOfWork,
    auditLog,
    emailPort,
    env.WEB_PUBLIC_ORIGIN,
  );
  const listInvitations = new ListInvitationsUseCase(tenancyRepo, authzRepo);
  const revokeInvitation = new RevokeInvitationUseCase(tenancyRepo, unitOfWork, auditLog);
  const createOfficeInvitation = new CreateOfficeInvitationUseCase(
    tenancyRepo,
    authzRepo,
    tenancyRepo,
    unitOfWork,
    auditLog,
    emailPort,
    env.WEB_PUBLIC_ORIGIN,
  );
  const listOfficeInvitations = new ListOfficeInvitationsUseCase(tenancyRepo, authzRepo);
  const revokeOfficeInvitation = new RevokeOfficeInvitationUseCase(
    tenancyRepo,
    unitOfWork,
    auditLog,
  );
  const getTenantPortalSummary = new GetTenantPortalSummaryUseCase(tenancyRepo);
  const previewTenantInvitation = new PreviewTenantInvitationUseCase(tenancyRepo, authzRepo);
  const acceptTenantInvitation = new AcceptTenantInvitationUseCase(
    tenancyRepo,
    authzRepo,
    passwordHasher,
    unitOfWork,
    auditLog,
  );
  const resolvePortalAccessContext = new ResolveTenantPortalAccessContextUseCase(
    tenancyRepo,
    authzRepo,
    authorizationEngine,
  );
  const startMemberSession = new StartMemberSessionUseCase(
    tenancyRepo,
    resolvePortalAccessContext,
    unitOfWork,
    auditLog,
  );
  const memberLogin = new MemberLoginUseCase(
    tenancyRepo,
    authzRepo,
    accountCredentials,
    passwordHasher,
    startMemberSession,
  );
  const verifyMemberTwoFactor = new VerifyMemberTwoFactorUseCase(
    tenancyRepo,
    authzRepo,
    accountCredentials,
    startMemberSession,
  );
  const memberLogout = new MemberLogoutUseCase(tenancyRepo);
  const requestMemberPasswordReset = new RequestMemberPasswordResetUseCase(
    tenancyRepo,
    authzRepo,
    accountCredentials,
    unitOfWork,
    emailPort,
    env.WEB_PUBLIC_ORIGIN,
    backgroundTasks,
  );
  const resetMemberPassword = new ResetMemberPasswordUseCase(
    tenancyRepo,
    authzRepo,
    accountCredentials,
    passwordHasher,
    unitOfWork,
    auditLog,
  );
  const listTenantMembers = new ListTenantMembersUseCase(tenancyRepo, authzRepo);
  const updateMemberRole = new UpdateMemberRoleUseCase(
    tenancyRepo,
    authzRepo,
    tenancyRepo,
    userDirectory,
    unitOfWork,
    auditLog,
  );
  const updateMemberStatus = new UpdateMemberStatusUseCase(
    tenancyRepo,
    authzRepo,
    tenancyRepo,
    unitOfWork,
    auditLog,
  );
  const deleteMemberPermanently = new DeleteMemberPermanentlyUseCase(
    tenancyRepo,
    authzRepo,
    unitOfWork,
    auditLog,
  );
  const attachMemberCustomRole = new AttachMemberCustomRoleUseCase(
    tenancyRepo,
    authzRepo,
    tenancyRepo,
    unitOfWork,
    auditLog,
  );
  const detachMemberCustomRole = new DetachMemberCustomRoleUseCase(
    tenancyRepo,
    authzRepo,
    unitOfWork,
    auditLog,
  );
  const transferOwnership = new TransferTenantOwnershipUseCase(
    tenancyRepo,
    authzRepo,
    userDirectory,
    unitOfWork,
    auditLog,
    emailPort,
    env.WEB_PUBLIC_ORIGIN,
  );
  const assignOfficeMember = new AssignOfficeMemberUseCase(
    tenancyRepo,
    authzRepo,
    tenancyRepo,
    unitOfWork,
    auditLog,
  );
  const listOfficeMembers = new ListOfficeMembersUseCase(tenancyRepo, authzRepo);
  const updateOfficeAssignment = new UpdateOfficeAssignmentUseCase(
    tenancyRepo,
    authzRepo,
    tenancyRepo,
    unitOfWork,
    auditLog,
  );
  const attachOfficeCustomRole = new AttachOfficeMemberCustomRoleUseCase(
    tenancyRepo,
    authzRepo,
    tenancyRepo,
    unitOfWork,
    auditLog,
  );
  const detachOfficeCustomRole = new DetachOfficeMemberCustomRoleUseCase(
    tenancyRepo,
    authzRepo,
    unitOfWork,
    auditLog,
  );

  let closing: Promise<void> | undefined;
  return {
    env,
    enableRateLimit: overrides.enableRateLimit ?? true,
    rateLimitNow: overrides.rateLimitNow,
    logger,
    errorTracker,
    pool,
    db,
    emailPort,
    auth,
    sessionResolver,
    actorSessionResolver,
    passwordHasher,
    clientDomains,
    clientOrigins,
    userDirectory,
    authzRepo,
    authorizationEngine,
    tenancyRepo,
    bootstrapSuperAdmin,
    getPlatformSummary,
    provisionPlatformAdmin,
    listPlatformAdmins,
    updatePlatformAdminStatus,
    listPlatformTenants,
    listPlatformTenantOffices,
    updatePlatformTenantStatus,
    updatePlatformSecuritySettings,
    getAccessSnapshot,
    listPermissions,
    listTenantRoles,
    listOfficeRoles,
    createCustomRole,
    updateCustomRole,
    deleteCustomRole,
    listTenantAuditLogs,
    listOfficeAuditLogs,
    listPlatformAuditLogs,
    subscriptionPlansRepo,
    listSubscriptionPlans,
    getSubscriptionPlan,
    listSubscriptionPlanTenants,
    createSubscriptionPlan,
    updateSubscriptionPlan,
    deleteSubscriptionPlan,
    resetSubscriptionPlans,
    createTenant,
    listUserTenants,
    getTenantSummary,
    createOffice,
    listOffices,
    listAccessibleOffices,
    getOfficeDetail,
    updateOffice,
    addTenantMemberToOffice,
    listAssignableOfficeRoles,
    transferOfficeOwnership,
    assignOfficeOwner,
    createInvitation,
    listInvitations,
    revokeInvitation,
    createOfficeInvitation,
    listOfficeInvitations,
    revokeOfficeInvitation,
    getTenantPortalSummary,
    previewTenantInvitation,
    acceptTenantInvitation,
    memberLogin,
    memberLogout,
    requestMemberPasswordReset,
    verifyMemberTwoFactor,
    resetMemberPassword,
    resolvePortalAccessContext,
    listTenantMembers,
    updateMemberRole,
    updateMemberStatus,
    deleteMemberPermanently,
    attachMemberCustomRole,
    detachMemberCustomRole,
    transferOwnership,
    assignOfficeMember,
    listOfficeMembers,
    updateOfficeAssignment,
    attachOfficeCustomRole,
    detachOfficeCustomRole,
    officeModuleRepo,
    moduleConfigRepo,
    numbering: numberingService,
    getPlatformTenantModules,
    updatePlatformTenantModules,
    getPlatformOfficeModules,
    updatePlatformOfficeModules,
    getOfficeModuleConfig,
    updateOfficeModuleConfig,
    getPlatformOfficeModuleConfig,
    updatePlatformOfficeModuleConfig,
    getTenantLabels,
    updateTenantLabels,
    getEffectiveOfficeLabels,
    getTenantInterfaceLabels,
    getCommerceAnalytics,
    getOfficeSummary,
    listOfficeModules,
    listFieldDefinitions,
    createFieldDefinition,
    updateFieldDefinition,
    retireFieldDefinition,
    getOfficeSettings,
    getPlatformOfficeCurrency,
    updateOfficeCurrency,
    listCustomers,
    getCustomer,
    createCustomer,
    updateCustomer,
    archiveCustomer,
    listProducts,
    getProduct,
    listOrders,
    getOrder,
    createOrder,
    updateOrderStatus,
    cancelOrder,
    releaseExpiredCodHolds,
    removeOldRecords,
    ledgerService: ledgerDeps.ledgerService,
    getClientLedger,
    recordPayment,
    voidPayment,
    adjustLedger,
    listBalances,
    listPayments,
    getPaymentGroupTotals,
    getFinanceSummary,
    listPaymentMethods,
    createPaymentMethod,
    renamePaymentMethod,
    archivePaymentMethod,
    reorderPaymentMethods,
    adjustStock,
    receiveStock,
    listStockMovements,
    listLowStock,
    createProduct,
    updateProduct,
    archiveProduct,
    addVariant,
    updateVariant,
    archiveVariant,
    requestImageUpload,
    confirmProductImage,
    reorderProductImages,
    updateProductImage,
    deleteProductImage,
    getFileWorkflow,
    createFileStage,
    updateFileStage,
    reorderFileStages,
    retireFileStage,
    replaceFileStageTransitions,
    setFileStageRequiredFields,
    invoiceTemplates,
    invoiceSeries,
    listFiles,
    getFile,
    createFile,
    updateFile,
    moveFileStage,
    completeFile,
    cancelFile,
    archiveFile,
    listFileHistory,
    authenticateStorefront,
    getStorefrontCatalog,
    listStorefrontProducts,
    getStorefrontProduct,
    storefrontCheckout,
    manageStorefrontChannels,
    invoices: invoiceUseCases,
    wallets: walletUseCases,
    expenses: expenseUseCases,
    receipts: receiptUseCases,
    backgroundTasks,
    // A second signal during the drain gets the same shutdown, not another one.
    close: () => {
      closing ??= (async () => {
        try {
          await backgroundTasks.drain(SHUTDOWN_DRAIN_MS);
          await errorTracker.close();
        } finally {
          await pool.end();
        }
      })();
      return closing;
    },
  };
}
