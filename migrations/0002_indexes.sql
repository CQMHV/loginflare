CREATE INDEX "session_userId_idx" on "session" ("userId");

CREATE INDEX "account_userId_idx" on "account" ("userId");

CREATE INDEX "verification_identifier_idx" on "verification" ("identifier");

CREATE INDEX "oauthClient_userId_idx" on "oauthClient" ("userId");

CREATE INDEX "oauthClientResource_clientId_idx" on "oauthClientResource" ("clientId");

CREATE INDEX "oauthClientResource_resourceId_idx" on "oauthClientResource" ("resourceId");

CREATE INDEX "oauthRefreshToken_clientId_idx" on "oauthRefreshToken" ("clientId");

CREATE INDEX "oauthRefreshToken_sessionId_idx" on "oauthRefreshToken" ("sessionId");

CREATE INDEX "oauthRefreshToken_userId_idx" on "oauthRefreshToken" ("userId");

CREATE INDEX "oauthRefreshToken_authorizationCodeId_idx" on "oauthRefreshToken" ("authorizationCodeId");

CREATE INDEX "oauthAccessToken_clientId_idx" on "oauthAccessToken" ("clientId");

CREATE INDEX "oauthAccessToken_sessionId_idx" on "oauthAccessToken" ("sessionId");

CREATE INDEX "oauthAccessToken_userId_idx" on "oauthAccessToken" ("userId");

CREATE INDEX "oauthAccessToken_authorizationCodeId_idx" on "oauthAccessToken" ("authorizationCodeId");

CREATE INDEX "oauthAccessToken_refreshId_idx" on "oauthAccessToken" ("refreshId");

CREATE INDEX "oauthConsent_clientId_idx" on "oauthConsent" ("clientId");

CREATE INDEX "oauthConsent_userId_idx" on "oauthConsent" ("userId");

CREATE UNIQUE INDEX "oauthClientResource_clientId_resourceId_uidx" on "oauthClientResource" ("clientId", "resourceId");

CREATE INDEX "oauthGrantPolicy_userId_idx" ON "oauthGrantPolicy" ("userId");

CREATE INDEX "oauthGrantPolicy_originalSessionId_idx" ON "oauthGrantPolicy" ("originalSessionId");

CREATE UNIQUE INDEX "user_username_unique" ON "user" ("username" COLLATE NOCASE);

CREATE INDEX "userEmail_userId_idx" ON "userEmail" ("userId");

CREATE INDEX "emailChallenge_userId_idx" ON "emailChallenge" ("userId");

CREATE INDEX "user_createdAt_id_idx" ON "user" ("createdAt" DESC, "id" DESC);

CREATE INDEX "session_userId_createdAt_id_idx" ON "session" ("userId", "createdAt" DESC, "id" DESC);

CREATE INDEX "oauthClient_referenceId_createdAt_clientId_idx" ON "oauthClient" ("referenceId", "createdAt" DESC, "clientId" DESC);

CREATE INDEX "oauthClient_referenceId_name_createdAt_clientId_idx" ON "oauthClient" ("referenceId", "name", "createdAt" DESC, "clientId" DESC);

CREATE INDEX "oauthClientUri_clientId_idx" ON "oauthClientUri" ("clientId");

CREATE INDEX "rateLimit_expiry_idx" ON "rateLimit" ("expiresAt", "id");

CREATE INDEX "emailChallenge_expiry_idx" ON "emailChallenge" ("expiresAt", "id");

CREATE INDEX "emailChallenge_target_idx" ON "emailChallenge" ("userId", "emailId", "purpose");

CREATE INDEX "verification_expiry_idx" ON "verification" ("expiresAt", "id");

CREATE INDEX "session_expiry_idx" ON "session" ("expiresAt", "id");

CREATE INDEX "oauthAccessToken_expiry_idx" ON "oauthAccessToken" ("expiresAt", "id");

CREATE INDEX "oauthRefreshToken_expiry_idx" ON "oauthRefreshToken" ("expiresAt", "id");

CREATE INDEX "oauthAccessToken_grant_expiry_idx" ON "oauthAccessToken" ("authorizationCodeId", "expiresAt" DESC);

CREATE INDEX "oauthRefreshToken_grant_expiry_idx" ON "oauthRefreshToken" ("authorizationCodeId", "expiresAt" DESC);

CREATE INDEX "oauthGrantPolicy_gc_idx" ON "oauthGrantPolicy" ("gcAfter", "authorizationCodeId");

CREATE INDEX "userAvatar_userId_idx" ON "userAvatar" ("userId");

CREATE INDEX "userAvatar_deleteAfter_id_idx" ON "userAvatar" ("deleteAfter", "id") WHERE "deleteAfter" IS NOT NULL;

CREATE INDEX "brandLogo_deleteAfter_id_idx" ON "brandLogo" ("deleteAfter", "id") WHERE "deleteAfter" IS NOT NULL;

CREATE UNIQUE INDEX "twoFactor_userId_idx" ON "twoFactor" ("userId");

CREATE INDEX "twoFactor_secret_idx" ON "twoFactor" ("secret");

CREATE INDEX "verification_value_identifier_idx" ON "verification" ("value", "identifier");

CREATE UNIQUE INDEX "account_provider_subject_idx" ON "account" ("providerId", "accountId");

CREATE INDEX "socialFlow_expiry_idx" ON "socialFlow" ("expiresAt", "id");

CREATE INDEX "socialFlow_user_idx" ON "socialFlow" ("userId");

CREATE INDEX "securityProof_expiry_idx" ON "securityProof" ("expiresAt", "id");

CREATE INDEX "socialIcon_deleteAfter_id_idx" ON "socialIcon" ("deleteAfter", "id") WHERE "deleteAfter" IS NOT NULL;

CREATE INDEX "socialConnection_public_idx" ON "socialConnection" ("enabled", "archived", "position", "id");

CREATE INDEX "socialConnection_iconId_idx" ON "socialConnection" ("iconId") WHERE "iconId" IS NOT NULL;

CREATE INDEX "oauthClient_ownerId_createdAt_clientId_idx" ON "oauthClient" ("ownerId", "createdAt" DESC, "clientId" DESC);

CREATE INDEX "oauthClient_ownerId_name_createdAt_clientId_idx" ON "oauthClient" ("ownerId", "name", "createdAt" DESC, "clientId" DESC);

CREATE INDEX "oauthAccountApplication_user_page_idx" ON "oauthAccountApplication" ("userId", "createdAt" DESC, "clientId" DESC);

CREATE INDEX "oauthConsent_user_client_idx" ON "oauthConsent" ("userId", "clientId");

CREATE INDEX "oauthGrantPolicy_user_client_idx" ON "oauthGrantPolicy" ("userId", "clientId");

CREATE INDEX "browserAccount_expiry_idx" ON "browserAccount" ("expiresAt", "id");

CREATE INDEX "browserAccount_session_idx" ON "browserAccount" ("sessionId");

CREATE INDEX "browserAuthFlow_expiry_idx" ON "browserAuthFlow" ("expiresAt", "id");

CREATE INDEX "browserAuthFlow_browser_idx" ON "browserAuthFlow" ("browserHash", "expiresAt");

CREATE INDEX "browserAuthFlow_user_idx" ON "browserAuthFlow" ("userId");

CREATE INDEX "browserAuthFlow_target_user_idx" ON "browserAuthFlow" ("targetUserId");

CREATE INDEX "apiPermission_resource_idx" ON "apiPermission" ("resourceId", "createdAt" DESC, "id" DESC);

CREATE INDEX "apiPermission_page_idx" ON "apiPermission" ("createdAt" DESC, "id" DESC);

CREATE INDEX "apiRole_page_idx" ON "apiRole" ("createdAt" DESC, "id" DESC);

CREATE INDEX "apiRolePermission_permission_idx" ON "apiRolePermission" ("permissionId", "roleId");

CREATE INDEX "apiUserRole_role_idx" ON "apiUserRole" ("roleId", "userId");

CREATE INDEX "oauthResource_page_idx" ON "oauthResource" ("createdAt" DESC, "id" DESC);

CREATE INDEX "auditLog_created_idx" ON "auditLog" ("createdAt", "id");

CREATE INDEX "auditLog_event_idx" ON "auditLog" ("event", "createdAt", "id");

CREATE INDEX "auditLog_outcome_idx" ON "auditLog" ("outcome", "createdAt", "id");

CREATE INDEX "auditLog_actor_idx" ON "auditLog" ("actorUserId", "createdAt", "id");

CREATE INDEX "auditLog_target_user_idx" ON "auditLog" ("targetUserId", "createdAt", "id");

CREATE INDEX "auditLog_client_idx" ON "auditLog" ("clientId", "createdAt", "id");

CREATE INDEX "auditLog_expiry_idx" ON "auditLog" ("expiresAt", "id");

CREATE INDEX "machineRole_page_idx" ON "machineRole" ("createdAt" DESC, "id" DESC);

CREATE INDEX "machineRolePermission_permission_idx" ON "machineRolePermission" ("permissionId", "roleId");

CREATE INDEX "machineAppRole_role_idx" ON "machineAppRole" ("roleId", "clientId");

CREATE INDEX "auditLog_actor_client_idx" ON "auditLog" ("actorClientId", "createdAt", "id");

CREATE INDEX "accountDeletion_pending_idx" ON "accountDeletion" ("status", "requestedAt", "id");

CREATE INDEX "accountDeletion_expiry_idx" ON "accountDeletion" ("expiresAt", "id");

CREATE INDEX "oauthGrantPolicy_client_deletion_idx" ON "oauthGrantPolicy" ("clientId", "authorizationCodeId");

CREATE INDEX "securityProof_user_deletion_idx" ON "securityProof" ("userId", "id");

CREATE INDEX "browserAccount_user_deletion_idx" ON "browserAccount" ("userId", "id");

CREATE INDEX "oauthAccountApplication_client_deletion_idx" ON "oauthAccountApplication" ("clientId", "userId");

CREATE INDEX "passkey_user_idx" ON "passkey" ("userId", "id");

CREATE INDEX "verification_passkey_registration_idx" ON "verification" (CASE WHEN json_valid("value") THEN json_extract("value", '$.userData.id') END);

CREATE INDEX "verification_passkey_permit_idx" ON "verification" (CASE WHEN json_valid("value") THEN json_extract("value", '$.userId') END);

CREATE INDEX "businessEvent_expiry_idx" ON "businessEvent" ("expiresAt", "id");

CREATE INDEX "webhookSubscription_created_idx" ON "webhookSubscription" ("createdAt", "id");

CREATE INDEX "webhookDelivery_due_idx" ON "webhookDelivery" ("status", "nextAttemptAt", "id");

CREATE INDEX "webhookDelivery_claim_idx" ON "webhookDelivery" ("status", "leaseUntil", "nextAttemptAt", "id");

CREATE INDEX "webhookDelivery_scan_idx" ON "webhookDelivery" ("status", "createdAt", "id");

CREATE INDEX "webhookDelivery_created_idx" ON "webhookDelivery" ("createdAt", "id");

CREATE INDEX "webhookDelivery_subscription_idx" ON "webhookDelivery" ("subscriptionId", "createdAt", "id");

CREATE INDEX "webhookDelivery_expiry_idx" ON "webhookDelivery" ("expiresAt", "id");

CREATE INDEX "webhookAttempt_delivery_idx" ON "webhookAttempt" ("deliveryId", "number");

CREATE INDEX "webhookAttempt_expiry_idx" ON "webhookAttempt" ("expiresAt", "id");

CREATE INDEX "securityProof_sessionId_idx" ON "securityProof" ("sessionId");
