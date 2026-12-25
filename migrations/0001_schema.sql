CREATE TABLE "user" ("id" text not null primary key, "name" text not null, "email" text not null unique, "emailVerified" integer not null, "image" text, "createdAt" date not null, "updatedAt" date not null, "role" text, "banned" integer, "banReason" text, "banExpires" date, "locale" text, "username" TEXT COLLATE NOCASE, "twoFactorEnabled" integer NOT NULL DEFAULT 0, "deletionRequestedAt" INTEGER);

CREATE TABLE "session" ("id" text not null primary key, "expiresAt" date not null, "token" text not null unique, "createdAt" date not null, "updatedAt" date not null, "ipAddress" text, "userAgent" text, "userId" text not null references "user" ("id") on delete cascade, "impersonatedBy" text, "oauthRevokedAt" TEXT, "socialFlowId" TEXT, "passkeyId" TEXT);

CREATE TABLE "account" ("id" text not null primary key, "accountId" text not null, "providerId" text not null, "userId" text not null references "user" ("id") on delete cascade, "accessToken" text, "refreshToken" text, "idToken" text, "accessTokenExpiresAt" date, "refreshTokenExpiresAt" date, "scope" text, "password" text, "createdAt" date not null, "updatedAt" date not null);

CREATE TABLE "verification" ("id" text not null primary key, "identifier" text not null, "value" text not null, "expiresAt" date not null, "createdAt" date not null, "updatedAt" date not null);

CREATE TABLE "rateLimit" ("id" text not null primary key, "key" text not null unique, "count" integer not null, "lastRequest" bigint not null, "expiresAt" INTEGER NOT NULL DEFAULT 0);

CREATE TABLE "jwks" ("id" text not null primary key, "publicKey" text not null, "privateKey" text not null, "createdAt" date not null, "expiresAt" date, "alg" text, "crv" text);

CREATE TABLE "oauthClient" ("id" text not null primary key, "clientId" text not null unique, "clientSecret" text, "clientDiscoveryId" text, "disabled" integer, "skipConsent" integer, "enableEndSession" integer, "subjectType" text, "scopes" text, "clientCredentialsScopes" text, "userId" text references "user" ("id") on delete cascade, "createdAt" date, "updatedAt" date, "name" text, "uri" text, "icon" text, "contacts" text, "tos" text, "policy" text, "softwareId" text, "softwareVersion" text, "softwareStatement" text, "redirectUris" text not null, "postLogoutRedirectUris" text, "backchannelLogoutUri" text, "backchannelLogoutSessionRequired" integer, "tokenEndpointAuthMethod" text, "applicationType" text, "jwks" text, "jwksUri" text, "grantTypes" text, "responseTypes" text, "requirePKCE" integer, "dpopBoundAccessTokens" integer, "referenceId" text, "metadata" text, "ownerId" TEXT REFERENCES "user" ("id") ON DELETE CASCADE, "ownerDisabled" INTEGER NOT NULL DEFAULT 0 CHECK ("ownerDisabled" IN (0, 1)), "adminSuspended" INTEGER NOT NULL DEFAULT 0 CHECK ("adminSuspended" IN (0, 1)), "managementUserId" TEXT, "managementSessionId" TEXT, "managementAdministrator" INTEGER NOT NULL DEFAULT 0 CHECK ("managementAdministrator" IN (0, 1)));

CREATE TABLE "oauthResource" ("id" text not null primary key, "identifier" text not null unique, "name" text not null, "accessTokenTtl" integer, "refreshTokenTtl" integer, "signingAlgorithm" text, "signingKeyId" text, "allowedScopes" text, "customClaims" text, "dpopBoundAccessTokensRequired" integer, "disabled" integer, "createdAt" date, "updatedAt" date, "policyVersion" integer, "metadata" text);

CREATE TABLE "oauthClientResource" ("id" text not null primary key, "clientId" text not null references "oauthClient" ("clientId") on delete cascade, "resourceId" text not null references "oauthResource" ("identifier") on delete cascade, "metadata" text, "createdAt" date);

CREATE TABLE "oauthRefreshToken" ("id" text not null primary key, "token" text not null unique, "clientId" text not null references "oauthClient" ("clientId") on delete cascade, "sessionId" text references "session" ("id") on delete set null, "userId" text not null references "user" ("id") on delete cascade, "referenceId" text, "authorizationCodeId" text, "resources" text, "requestedUserInfoClaims" text, "expiresAt" date not null, "createdAt" date not null, "revoked" date, "rotatedAt" date, "rotationReplayResponse" text, "rotationReplayExpiresAt" date, "authTime" date, "confirmation" text, "scopes" text not null);

CREATE TABLE "oauthAccessToken" ("id" text not null primary key, "token" text not null unique, "clientId" text not null references "oauthClient" ("clientId") on delete cascade, "sessionId" text references "session" ("id") on delete set null, "userId" text references "user" ("id") on delete cascade, "referenceId" text, "authorizationCodeId" text, "resources" text, "requestedUserInfoClaims" text, "refreshId" text references "oauthRefreshToken" ("id") on delete cascade, "expiresAt" date not null, "createdAt" date not null, "revoked" date, "confirmation" text, "scopes" text not null);

CREATE TABLE "oauthConsent" ("id" text not null primary key, "clientId" text not null references "oauthClient" ("clientId") on delete cascade, "userId" text references "user" ("id") on delete cascade, "referenceId" text, "resources" text, "requestedUserInfoClaims" text, "scopes" text not null, "createdAt" date not null, "updatedAt" date not null);

CREATE TABLE "oauthClientAssertion" ("id" text not null primary key, "expiresAt" date not null);

CREATE TABLE "oauthGrantPolicy" (
    "authorizationCodeId" TEXT NOT NULL PRIMARY KEY,
    "userId" TEXT NOT NULL REFERENCES "user" ("id") ON DELETE CASCADE,
    "clientId" TEXT NOT NULL REFERENCES "oauthClient" ("clientId") ON DELETE CASCADE,
    "originalSessionId" TEXT NOT NULL,
    "revokedAt" TEXT
, "gcAfter" TEXT NOT NULL DEFAULT '1970-01-01T00:00:00.000Z', "activatedAt" TEXT);

CREATE TABLE "userEmail" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "userId" TEXT NOT NULL REFERENCES "user" ("id") ON DELETE CASCADE,
    "email" TEXT NOT NULL COLLATE NOCASE UNIQUE,
    "verified" INTEGER NOT NULL DEFAULT 0 CHECK ("verified" IN (0, 1)),
    "createdAt" INTEGER NOT NULL,
    CHECK ("email" = lower(trim("email")))
);

CREATE TABLE "emailChallenge" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "userId" TEXT NOT NULL REFERENCES "user" ("id") ON DELETE CASCADE,
    "emailId" TEXT NOT NULL REFERENCES "userEmail" ("id") ON DELETE CASCADE,
    "purpose" TEXT NOT NULL CHECK ("purpose" IN ('verify', 'recovery')),
    "codeHash" TEXT NOT NULL,
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "expiresAt" INTEGER NOT NULL,
    "createdAt" INTEGER NOT NULL
);

CREATE TABLE "oauthClientUri" (
    "clientId" TEXT NOT NULL REFERENCES "oauthClient" ("clientId") ON DELETE CASCADE,
    "kind" TEXT NOT NULL CHECK ("kind" IN ('redirect-origin', 'post-logout-uri')),
    "value" TEXT NOT NULL,
    PRIMARY KEY ("kind", "value", "clientId")
);

CREATE TABLE "maintenanceCursor" (
    "tableName" TEXT NOT NULL PRIMARY KEY,
    "expiresAt" TEXT NOT NULL,
    "id" TEXT NOT NULL
);

CREATE TABLE "userAvatar" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "userId" TEXT REFERENCES "user" ("id") ON DELETE SET NULL,
    "url" TEXT NOT NULL UNIQUE,
    "createdAt" INTEGER NOT NULL,
    "deleteAfter" INTEGER
);

CREATE TABLE "brandLogo" (
    "id" TEXT PRIMARY KEY NOT NULL,
    "createdAt" INTEGER NOT NULL,
    "deleteAfter" INTEGER
);

CREATE TABLE "siteBranding" (
    "id" INTEGER PRIMARY KEY NOT NULL CHECK ("id" = 1),
    "name" TEXT NOT NULL CHECK (length("name") BETWEEN 1 AND 100),
    "primaryColor" TEXT NOT NULL,
    "logoId" TEXT REFERENCES "brandLogo" ("id"),
    "revision" INTEGER NOT NULL DEFAULT 0
, "colorScheme" TEXT NOT NULL DEFAULT 'tonal-spot'
CHECK ("colorScheme" IN ('tonal-spot', 'fidelity', 'monochrome', 'neutral', 'vibrant', 'expressive', 'content', 'rainbow', 'fruit-salad')));

CREATE TABLE "twoFactor" (
    "id" text NOT NULL PRIMARY KEY,
    "secret" text NOT NULL,
    "backupCodes" text NOT NULL,
    "userId" text NOT NULL REFERENCES "user" ("id") ON DELETE CASCADE,
    "verified" integer DEFAULT 1,
    "failedVerificationCount" integer DEFAULT 0,
    "lockedUntil" date
);

CREATE TABLE "socialFlow" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "connectionId" TEXT NOT NULL REFERENCES "socialConnection" ("id"),
    "revision" INTEGER NOT NULL,
    "browserHash" TEXT NOT NULL,
    "purpose" TEXT NOT NULL CHECK ("purpose" IN ('login', 'link', 'reauth', 'test')),
    "userId" TEXT REFERENCES "user" ("id") ON DELETE CASCADE,
    "sessionId" TEXT,
    "stage" TEXT NOT NULL,
    "data" TEXT NOT NULL,
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "expiresAt" INTEGER NOT NULL
);

CREATE TABLE "securityProof" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "userId" TEXT NOT NULL REFERENCES "user" ("id") ON DELETE CASCADE,
    "sessionId" TEXT NOT NULL REFERENCES "session" ("id") ON DELETE CASCADE,
    "purpose" TEXT NOT NULL,
    "expiresAt" INTEGER NOT NULL,
    "used" INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE "socialIcon" (
    "id" TEXT PRIMARY KEY NOT NULL,
    "createdAt" INTEGER NOT NULL,
    "deleteAfter" INTEGER
);

CREATE TABLE "socialConnection" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "name" TEXT NOT NULL,
    "type" TEXT NOT NULL CHECK ("type" IN ('google', 'github', 'microsoft', 'discord', 'x', 'telegram', 'oidc', 'oauth2')),
    "config" TEXT NOT NULL,
    "secret" TEXT,
    "enabled" INTEGER NOT NULL DEFAULT 0,
    "archived" INTEGER NOT NULL DEFAULT 0,
    "position" INTEGER NOT NULL DEFAULT 0,
    "revision" INTEGER NOT NULL DEFAULT 0,
    "identityLocked" INTEGER NOT NULL DEFAULT 0,
    "createdAt" DATE NOT NULL,
    "updatedAt" DATE NOT NULL,
    "iconId" TEXT REFERENCES "socialIcon" ("id")
);

CREATE TABLE "oauthAccountApplication" (
    "userId" TEXT NOT NULL REFERENCES "user" ("id") ON DELETE CASCADE,
    "clientId" TEXT NOT NULL REFERENCES "oauthClient" ("clientId") ON DELETE CASCADE,
    "scopes" TEXT NOT NULL,
    "createdAt" TEXT NOT NULL,
    PRIMARY KEY ("userId", "clientId")
);

CREATE TABLE "browserAccount" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "browserHash" TEXT NOT NULL,
    "userId" TEXT NOT NULL REFERENCES "user" ("id") ON DELETE CASCADE,
    "sessionId" TEXT REFERENCES "session" ("id") ON DELETE SET NULL,
    "slot" INTEGER CHECK ("slot" BETWEEN 0 AND 4),
    "rememberMe" INTEGER NOT NULL DEFAULT 1 CHECK ("rememberMe" IN (0, 1)),
    "lastUsedAt" DATE NOT NULL,
    "expiresAt" INTEGER NOT NULL,
    UNIQUE ("browserHash", "userId"),
    UNIQUE ("browserHash", "slot")
);

CREATE TABLE "browserAuthFlow" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "browserHash" TEXT NOT NULL,
    "kind" TEXT NOT NULL CHECK ("kind" IN ('login', 'add', 'reauth', 'oauth')),
    "accountId" TEXT REFERENCES "browserAccount" ("id") ON DELETE CASCADE,
    "targetUserId" TEXT REFERENCES "user" ("id") ON DELETE CASCADE,
    "originSessionId" TEXT,
    "userId" TEXT REFERENCES "user" ("id") ON DELETE CASCADE,
    "sessionId" TEXT,
    "status" TEXT NOT NULL DEFAULT 'pending' CHECK ("status" IN ('pending', 'authenticated', 'selected')),
    "locale" TEXT NOT NULL CHECK ("locale" IN ('en-US', 'zh-CN')),
    "oauthQuery" TEXT NOT NULL DEFAULT '',
    "upstreamState" TEXT UNIQUE,
    "expiresAt" INTEGER NOT NULL
);

CREATE TABLE "apiPermission" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "resourceId" TEXT NOT NULL REFERENCES "oauthResource" ("id") ON DELETE CASCADE,
    "scope" TEXT NOT NULL UNIQUE,
    "name" TEXT NOT NULL,
    "description" TEXT NOT NULL DEFAULT '',
    "createdAt" DATE NOT NULL
);

CREATE TABLE "apiRole" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "name" TEXT NOT NULL UNIQUE,
    "description" TEXT NOT NULL DEFAULT '',
    "createdAt" DATE NOT NULL
);

CREATE TABLE "apiRolePermission" (
    "roleId" TEXT NOT NULL REFERENCES "apiRole" ("id") ON DELETE CASCADE,
    "permissionId" TEXT NOT NULL REFERENCES "apiPermission" ("id") ON DELETE CASCADE,
    PRIMARY KEY ("roleId", "permissionId")
);

CREATE TABLE "apiUserRole" (
    "userId" TEXT NOT NULL REFERENCES "user" ("id") ON DELETE CASCADE,
    "roleId" TEXT NOT NULL REFERENCES "apiRole" ("id") ON DELETE CASCADE,
    PRIMARY KEY ("userId", "roleId")
);

CREATE TABLE "apiGrantScope" (
    "authorizationCodeId" TEXT NOT NULL PRIMARY KEY REFERENCES "oauthGrantPolicy" ("authorizationCodeId") ON DELETE CASCADE DEFERRABLE INITIALLY DEFERRED,
    "scopes" TEXT NOT NULL,
    "resources" TEXT NOT NULL
);

CREATE TABLE "apiAccessWrite" (
    "id" TEXT NOT NULL PRIMARY KEY CHECK ("id" = 'access'),
    "userId" TEXT NOT NULL,
    "sessionId" TEXT NOT NULL
);

CREATE TABLE "auditLog" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "event" TEXT NOT NULL,
    "outcome" TEXT NOT NULL CHECK ("outcome" IN ('success', 'failure')),
    "actorUserId" TEXT,
    "targetUserId" TEXT,
    "clientId" TEXT,
    "targetType" TEXT,
    "targetId" TEXT,
    "reason" TEXT,
    "requestId" TEXT NOT NULL,
    "ipAddress" TEXT,
    "userAgent" TEXT,
    "createdAt" DATE NOT NULL,
    "expiresAt" INTEGER NOT NULL
, "actorClientId" TEXT
    CHECK ("actorClientId" IS NULL OR "actorUserId" IS NULL));

CREATE TABLE "machineApp" (
    "clientId" TEXT NOT NULL PRIMARY KEY REFERENCES "oauthClient" ("clientId") ON DELETE CASCADE,
    "version" INTEGER NOT NULL DEFAULT 1 CHECK ("version" > 0)
);

CREATE TABLE "machineRole" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "name" TEXT NOT NULL UNIQUE,
    "description" TEXT NOT NULL DEFAULT '',
    "createdAt" TEXT NOT NULL
);

CREATE TABLE "machineRolePermission" (
    "roleId" TEXT NOT NULL REFERENCES "machineRole" ("id") ON DELETE CASCADE,
    "permissionId" TEXT NOT NULL REFERENCES "apiPermission" ("id") ON DELETE CASCADE,
    PRIMARY KEY ("roleId", "permissionId")
);

CREATE TABLE "machineRoleManagementScope" (
    "roleId" TEXT NOT NULL REFERENCES "machineRole" ("id") ON DELETE CASCADE,
    "scope" TEXT NOT NULL CHECK ("scope" IN ('management:users:read', 'management:users:write', 'management:applications:read', 'management:applications:write', 'management:resources:read', 'management:resources:write', 'management:roles:read', 'management:roles:write', 'management:role-assignments:read', 'management:role-assignments:write', 'management:audit:read')),
    PRIMARY KEY ("roleId", "scope")
);

CREATE TABLE "machineAppRole" (
    "clientId" TEXT NOT NULL REFERENCES "machineApp" ("clientId") ON DELETE CASCADE,
    "roleId" TEXT NOT NULL REFERENCES "machineRole" ("id") ON DELETE CASCADE,
    PRIMARY KEY ("clientId", "roleId")
);

CREATE VIEW "machineScope" AS
    SELECT a."clientId", p."scope", r."identifier" AS "resource" FROM "machineAppRole" a
    JOIN "machineRolePermission" rp ON rp."roleId" = a."roleId" JOIN "apiPermission" p ON p."id" = rp."permissionId"
    JOIN "oauthResource" r ON r."id" = p."resourceId"
    UNION
    SELECT a."clientId", s."scope", 'urn:loginflare:management' AS "resource" FROM "machineAppRole" a
    JOIN "machineRoleManagementScope" s ON s."roleId" = a."roleId";

CREATE TABLE "machineWrite" (
    "id" TEXT NOT NULL PRIMARY KEY CHECK ("id" = 'machine'),
    "clientId" TEXT NOT NULL,
    "version" INTEGER NOT NULL,
    "scope" TEXT NOT NULL,
    "expiresAt" INTEGER NOT NULL,
    "targetUserId" TEXT
);

CREATE TABLE "lfInstallation" (
    "id" INTEGER PRIMARY KEY CHECK ("id" = 1),
    "instanceId" TEXT NOT NULL UNIQUE,
    "origin" TEXT NOT NULL,
    "zoneName" TEXT NOT NULL,
    "adminEmail" TEXT NOT NULL,
    "fingerprint" TEXT NOT NULL CHECK (length("fingerprint") = 64),
    "invitationHash" TEXT,
    "invitationExpiresAt" INTEGER,
    "lastInvitationAt" INTEGER NOT NULL DEFAULT 0,
    "completedAt" INTEGER
);

CREATE TABLE "accountDeletion" (
    "id" TEXT PRIMARY KEY NOT NULL,
    "userId" TEXT NOT NULL UNIQUE,
    "applicationIds" TEXT NOT NULL,
    "requestedAt" INTEGER NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'pending' CHECK ("status" IN ('pending', 'complete')),
    "stage" INTEGER NOT NULL DEFAULT 0,
    "lease" TEXT,
    "leaseUntil" INTEGER NOT NULL DEFAULT 0,
    "completedAt" INTEGER,
    "expiresAt" INTEGER
);

CREATE TABLE "passkey" (
    "id" TEXT PRIMARY KEY NOT NULL,
    "name" TEXT,
    "publicKey" TEXT NOT NULL,
    "userId" TEXT NOT NULL REFERENCES "user" ("id") ON DELETE CASCADE,
    "credentialID" TEXT NOT NULL UNIQUE,
    "counter" INTEGER NOT NULL,
    "deviceType" TEXT NOT NULL,
    "backedUp" INTEGER NOT NULL,
    "transports" TEXT,
    "createdAt" DATE,
    "aaguid" TEXT
);

CREATE TABLE "businessEvent" (
    "id" TEXT PRIMARY KEY NOT NULL,
    "type" TEXT NOT NULL CHECK ("type" IN ('user.created','email.verified','user.updated','user.suspended','user.restored','user.deleted')),
    "subjectId" TEXT NOT NULL,
    "data" TEXT NOT NULL CHECK (json_valid("data")),
    "createdAt" TEXT NOT NULL,
    "expiresAt" INTEGER NOT NULL
);

CREATE TABLE "webhookSubscription" (
    "id" TEXT PRIMARY KEY NOT NULL,
    "name" TEXT NOT NULL,
    "url" TEXT NOT NULL,
    "events" TEXT NOT NULL CHECK (json_valid("events")),
    "secret" TEXT NOT NULL,
    "enabled" INTEGER NOT NULL DEFAULT 0 CHECK ("enabled" IN (0,1)),
    "version" INTEGER NOT NULL DEFAULT 1,
    "generation" INTEGER NOT NULL DEFAULT 1,
    "createdAt" TEXT NOT NULL
);

CREATE TABLE "webhookDelivery" (
    "id" TEXT PRIMARY KEY NOT NULL,
    "eventId" TEXT NOT NULL REFERENCES "businessEvent" ("id") ON DELETE RESTRICT,
    "subscriptionId" TEXT NOT NULL REFERENCES "webhookSubscription" ("id") ON DELETE RESTRICT,
    "generation" INTEGER NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'pending' CHECK ("status" IN ('pending','succeeded','failed','cancelled')),
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "totalAttempts" INTEGER NOT NULL DEFAULT 0,
    "cycle" INTEGER NOT NULL DEFAULT 0,
    "nextAttemptAt" INTEGER NOT NULL,
    "lease" TEXT,
    "leaseUntil" INTEGER NOT NULL DEFAULT 0,
    "lastCode" TEXT,
    "httpStatus" INTEGER,
    "createdAt" TEXT NOT NULL,
    "completedAt" INTEGER,
    "expiresAt" INTEGER,
    UNIQUE ("eventId", "subscriptionId")
);

CREATE TABLE "webhookAttempt" (
    "id" TEXT PRIMARY KEY NOT NULL,
    "deliveryId" TEXT NOT NULL REFERENCES "webhookDelivery" ("id") ON DELETE RESTRICT,
    "number" INTEGER NOT NULL,
    "cycle" INTEGER NOT NULL,
    "outcome" TEXT NOT NULL DEFAULT 'pending' CHECK ("outcome" IN ('pending','succeeded','failed','uncertain')),
    "code" TEXT,
    "httpStatus" INTEGER,
    "createdAt" TEXT NOT NULL,
    "completedAt" INTEGER,
    "expiresAt" INTEGER,
    UNIQUE ("deliveryId", "number")
);

INSERT INTO "siteBranding" ("id", "name", "primaryColor") VALUES (1, 'Loginflare', '#f38020');

INSERT INTO "oauthResource" ("id", "identifier", "name", "accessTokenTtl", "allowedScopes", "disabled", "policyVersion", "createdAt", "updatedAt")
VALUES ('loginflare-management', 'urn:loginflare:management', 'Loginflare Management API', 300, '["management:users:read","management:users:write","management:applications:read","management:applications:write","management:resources:read","management:resources:write","management:roles:read","management:roles:write","management:role-assignments:read","management:role-assignments:write","management:audit:read"]', 0, 1, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), strftime('%Y-%m-%dT%H:%M:%fZ', 'now'));
