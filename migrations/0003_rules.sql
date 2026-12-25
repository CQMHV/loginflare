CREATE TRIGGER "oauthGrantPolicy_revoke_tokens" AFTER UPDATE OF "revokedAt" ON "oauthGrantPolicy"
WHEN NEW."revokedAt" IS NOT NULL
BEGIN
    UPDATE "oauthRefreshToken" SET "revoked" = NEW."revokedAt"
        WHERE "authorizationCodeId" = NEW."authorizationCodeId" AND "revoked" IS NULL;
    UPDATE "oauthAccessToken" SET "revoked" = NEW."revokedAt"
        WHERE "authorizationCodeId" = NEW."authorizationCodeId" AND "revoked" IS NULL;
END;

CREATE TRIGGER "session_revoke_oauth_grants" AFTER UPDATE OF "oauthRevokedAt" ON "session"
WHEN NEW."oauthRevokedAt" IS NOT NULL
BEGIN
    UPDATE "oauthGrantPolicy" SET "revokedAt" = NEW."oauthRevokedAt"
        WHERE "originalSessionId" = NEW."id" AND "revokedAt" IS NULL;
END;

CREATE TRIGGER "userEmail_limit_guard" BEFORE INSERT ON "userEmail"
WHEN NOT EXISTS (SELECT 1 FROM "userEmail" WHERE "email" = NEW."email")
    AND (SELECT COUNT(*) FROM "userEmail" WHERE "userId" = NEW."userId") >= 10
BEGIN
    SELECT RAISE(ABORT, 'EMAIL_LIMIT_REACHED');
END;

CREATE TRIGGER "user_email_register" AFTER INSERT ON "user"
BEGIN
    INSERT INTO "userEmail" ("id", "userId", "email", "verified", "createdAt")
        VALUES ('primary:' || NEW."id", NEW."id", lower(NEW."email"), NEW."emailVerified", CAST(unixepoch('now') * 1000 AS INTEGER));
END;

CREATE TRIGGER "user_email_owner_guard" BEFORE UPDATE OF "email" ON "user"
WHEN EXISTS (SELECT 1 FROM "userEmail" WHERE "email" = lower(NEW."email") AND "userId" <> NEW."id")
BEGIN
    SELECT RAISE(ABORT, 'EMAIL_ALREADY_EXISTS');
END;

CREATE TRIGGER "user_email_verified_target_guard" BEFORE UPDATE OF "email" ON "user"
WHEN lower(NEW."email") <> lower(OLD."email") AND NOT EXISTS (
    SELECT 1 FROM "userEmail" WHERE "email" = lower(NEW."email") AND "userId" = NEW."id" AND "verified" = 1
)
BEGIN
    SELECT RAISE(ABORT, 'EMAIL_NOT_VERIFIED');
END;

CREATE TRIGGER "user_email_sync" AFTER UPDATE OF "email", "emailVerified" ON "user"
BEGIN
    INSERT INTO "userEmail" ("id", "userId", "email", "verified", "createdAt")
        VALUES ('email:' || lower(hex(randomblob(16))), NEW."id", lower(NEW."email"), NEW."emailVerified", CAST(unixepoch('now') * 1000 AS INTEGER))
        ON CONFLICT ("email") DO UPDATE SET "verified" = NEW."emailVerified";
END;

CREATE TRIGGER "userEmail_primary_delete_guard" BEFORE DELETE ON "userEmail"
WHEN EXISTS (SELECT 1 FROM "user" WHERE "id" = OLD."userId" AND "email" = OLD."email" COLLATE NOCASE)
BEGIN
    SELECT RAISE(ABORT, 'PRIMARY_EMAIL_REQUIRED');
END;

CREATE TRIGGER "userEmail_address_immutable" BEFORE UPDATE OF "userId", "email" ON "userEmail"
WHEN NEW."userId" <> OLD."userId" OR NEW."email" <> OLD."email"
BEGIN
    SELECT RAISE(ABORT, 'EMAIL_ADDRESS_IMMUTABLE');
END;

CREATE TRIGGER "userEmail_remove_invalidate_proofs" AFTER DELETE ON "userEmail"
BEGIN
    DELETE FROM "verification" WHERE "value" = OLD."userId" AND "identifier" LIKE 'reset-password:%';
END;

CREATE TRIGGER "account_password_invalidate_proofs" AFTER UPDATE OF "password" ON "account"
WHEN NEW."password" IS NOT OLD."password"
BEGIN
    DELETE FROM "emailChallenge" WHERE "userId" = NEW."userId";
    DELETE FROM "verification" WHERE "value" = NEW."userId" AND "identifier" LIKE 'reset-password:%';
END;

CREATE TRIGGER "oauthClient_uri_register" AFTER INSERT ON "oauthClient"
BEGIN
    INSERT OR IGNORE INTO "oauthClientUri" ("clientId", "kind", "value")
        SELECT NEW."clientId", 'redirect-origin', value
        FROM json_each(COALESCE(json_extract(NEW."metadata", '$.loginflareRedirectOrigins'), '[]'));
    INSERT OR IGNORE INTO "oauthClientUri" ("clientId", "kind", "value")
        SELECT NEW."clientId", 'post-logout-uri', value
        FROM json_each(COALESCE(NEW."postLogoutRedirectUris", '[]'));
END;

CREATE TRIGGER "oauthClient_uri_sync" AFTER UPDATE OF "metadata", "postLogoutRedirectUris" ON "oauthClient"
BEGIN
    DELETE FROM "oauthClientUri" WHERE "clientId" = NEW."clientId";
    INSERT OR IGNORE INTO "oauthClientUri" ("clientId", "kind", "value")
        SELECT NEW."clientId", 'redirect-origin', value
        FROM json_each(COALESCE(json_extract(NEW."metadata", '$.loginflareRedirectOrigins'), '[]'));
    INSERT OR IGNORE INTO "oauthClientUri" ("clientId", "kind", "value")
        SELECT NEW."clientId", 'post-logout-uri', value
        FROM json_each(COALESCE(NEW."postLogoutRedirectUris", '[]'));
END;

CREATE TRIGGER "user_avatar_changed" AFTER UPDATE OF "image" ON "user"
WHEN OLD."image" IS NOT NEW."image"
BEGIN
    UPDATE "userAvatar" SET "deleteAfter" = CAST(unixepoch('subsec') * 1000 AS INTEGER)
        WHERE "userId" = NEW."id" AND "url" = OLD."image";
    UPDATE "userAvatar" SET "deleteAfter" = NULL
        WHERE "userId" = NEW."id" AND "url" = NEW."image";
END;

CREATE TRIGGER "user_avatar_deleted" BEFORE DELETE ON "user"
BEGIN
    UPDATE "userAvatar" SET "deleteAfter" = CAST(unixepoch('subsec') * 1000 AS INTEGER)
        WHERE "userId" = OLD."id";
END;

CREATE TRIGGER "site_branding_logo_changed" AFTER UPDATE OF "logoId" ON "siteBranding"
WHEN OLD."logoId" IS NOT NEW."logoId"
BEGIN
    UPDATE "brandLogo" SET "deleteAfter" = CAST(unixepoch('subsec') * 1000 AS INTEGER) + 3600000 WHERE "id" = OLD."logoId";
    UPDATE "brandLogo" SET "deleteAfter" = NULL WHERE "id" = NEW."logoId";
END;

CREATE TRIGGER "social_password_changed" AFTER UPDATE OF "password" ON "account"
WHEN OLD."password" IS NOT NEW."password"
BEGIN
    DELETE FROM "verification" WHERE "identifier" LIKE '2fa-%' AND "value" = NEW."userId";
    DELETE FROM "verification" WHERE "identifier" LIKE 'social-mfa:%' AND "value" IN (SELECT "id" FROM "socialFlow" WHERE "userId" = NEW."userId");
    DELETE FROM "socialFlow" WHERE "userId" = NEW."userId";
    DELETE FROM "securityProof" WHERE "userId" = NEW."userId";
END;

CREATE TRIGGER "social_password_added" AFTER INSERT ON "account"
WHEN NEW."providerId" = 'credential' AND NEW."password" IS NOT NULL
BEGIN
    DELETE FROM "verification" WHERE "identifier" LIKE '2fa-%' AND "value" = NEW."userId";
    DELETE FROM "verification" WHERE "identifier" LIKE 'social-mfa:%' AND "value" IN (SELECT "id" FROM "socialFlow" WHERE "userId" = NEW."userId");
    DELETE FROM "socialFlow" WHERE "userId" = NEW."userId";
    DELETE FROM "securityProof" WHERE "userId" = NEW."userId";
END;

CREATE TRIGGER "social_identity_lock" AFTER INSERT ON "account"
BEGIN
    UPDATE "socialConnection" SET "identityLocked" = 1 WHERE "id" = NEW."providerId";
END;

CREATE TRIGGER "social_identity_immutable" BEFORE UPDATE ON "socialConnection"
WHEN OLD."identityLocked" = 1 AND (NEW."identityLocked" <> 1 OR NEW."type" IS NOT OLD."type"
    OR json_extract(NEW."config", '$.clientId') IS NOT json_extract(OLD."config", '$.clientId')
    OR json_extract(NEW."config", '$.tenantId') IS NOT json_extract(OLD."config", '$.tenantId')
    OR json_extract(NEW."config", '$.issuer') IS NOT json_extract(OLD."config", '$.issuer')
    OR json_extract(NEW."config", '$.discoveryUrl') IS NOT json_extract(OLD."config", '$.discoveryUrl')
    OR json_extract(NEW."config", '$.authorizationUrl') IS NOT json_extract(OLD."config", '$.authorizationUrl')
    OR json_extract(NEW."config", '$.tokenUrl') IS NOT json_extract(OLD."config", '$.tokenUrl')
    OR json_extract(NEW."config", '$.userInfoUrl') IS NOT json_extract(OLD."config", '$.userInfoUrl')
    OR json_extract(NEW."config", '$.fields.subject') IS NOT json_extract(OLD."config", '$.fields.subject'))
BEGIN
    SELECT RAISE(ABORT, 'SOCIAL_IDENTITY_CONFIG_LOCKED');
END;

CREATE TRIGGER "social_session_origin" BEFORE INSERT ON "session"
WHEN NEW."socialFlowId" IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM "socialFlow" f JOIN "socialConnection" c ON c."id" = f."connectionId"
    WHERE f."id" = NEW."socialFlowId" AND f."expiresAt" > CAST(unixepoch('subsec') * 1000 AS INTEGER)
    AND f."stage" IN ('exchanging', 'verified-email', 'mfa') AND (f."userId" IS NULL OR f."userId" = NEW."userId")
    AND c."revision" = f."revision" AND c."enabled" = 1 AND c."archived" = 0
    AND (f."purpose" = 'login' OR (f."purpose" = 'reauth' AND EXISTS (
        SELECT 1 FROM "session" s WHERE s."id" = f."sessionId" AND s."userId" = f."userId"
        AND s."expiresAt" > strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))))
)
BEGIN
    SELECT RAISE(ABORT, 'SOCIAL_FLOW_EXPIRED');
END;

CREATE TRIGGER "social_icon_created" AFTER INSERT ON "socialConnection"
WHEN NEW."iconId" IS NOT NULL
BEGIN
    UPDATE "socialIcon" SET "deleteAfter" = NULL WHERE "id" = NEW."iconId";
END;

CREATE TRIGGER "social_icon_changed" AFTER UPDATE OF "iconId" ON "socialConnection"
WHEN OLD."iconId" IS NOT NEW."iconId"
BEGIN
    UPDATE "socialIcon" SET "deleteAfter" = CAST(unixepoch('subsec') * 1000 AS INTEGER) + 3600000
        WHERE "id" = OLD."iconId" AND NOT EXISTS (SELECT 1 FROM "socialConnection" WHERE "iconId" = OLD."iconId");
    UPDATE "socialIcon" SET "deleteAfter" = NULL WHERE "id" = NEW."iconId";
END;

CREATE TRIGGER "social_icon_removed" AFTER DELETE ON "socialConnection"
BEGIN
    UPDATE "socialIcon" SET "deleteAfter" = CAST(unixepoch('subsec') * 1000 AS INTEGER) + 3600000
        WHERE "id" = OLD."iconId" AND NOT EXISTS (SELECT 1 FROM "socialConnection" WHERE "iconId" = OLD."iconId");
END;

CREATE TRIGGER "oauthClient_owner_immutable" BEFORE UPDATE OF "ownerId" ON "oauthClient"
WHEN NEW."ownerId" IS NOT OLD."ownerId"
BEGIN
    SELECT RAISE(ABORT, 'APPLICATION_OWNERSHIP_IMMUTABLE');
END;

CREATE TRIGGER "oauthClient_owner_limit" BEFORE INSERT ON "oauthClient"
WHEN NEW."ownerId" IS NOT NULL AND (SELECT COUNT(*) FROM "oauthClient" WHERE "ownerId" = NEW."ownerId") >= 20
BEGIN
    SELECT RAISE(ABORT, 'APPLICATION_LIMIT');
END;

CREATE TRIGGER "verification_oauth_code_guard" BEFORE INSERT ON "verification"
WHEN CASE WHEN json_valid(NEW."value") THEN json_extract(NEW."value", '$.type') END = 'authorization_code'
BEGIN
    SELECT CASE WHEN NOT EXISTS (
        SELECT 1 FROM "session" s JOIN "user" u ON u."id" = s."userId"
        JOIN "oauthClient" a ON a."clientId" = json_extract(NEW."value", '$.query.client_id')
        WHERE s."id" = json_extract(NEW."value", '$.sessionId')
            AND s."userId" = json_extract(NEW."value", '$.userId')
            AND s."oauthRevokedAt" IS NULL AND s."expiresAt" > strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
            AND u."emailVerified" = 1 AND coalesce(u."banned", 0) = 0 AND coalesce(a."disabled", 0) = 0
            AND EXISTS (SELECT 1 FROM "oauthConsent" c WHERE c."userId" = s."userId" AND c."clientId" = a."clientId")
            AND NOT EXISTS (
                SELECT 1 FROM json_each('[' || replace(json_quote(trim(json_extract(NEW."value", '$.query.scope'))), ' ', '","') || ']') requested
                WHERE requested."value" <> '' AND NOT EXISTS (
                    SELECT 1 FROM "oauthConsent" c, json_each(c."scopes") allowed
                    WHERE c."userId" = s."userId" AND c."clientId" = a."clientId" AND allowed."value" = requested."value"
                )
            )
    ) THEN RAISE(ABORT, 'OAUTH_GRANT_UNAVAILABLE') END;
END;

CREATE TRIGGER "verification_oauth_code_register" AFTER INSERT ON "verification"
WHEN CASE WHEN json_valid(NEW."value") THEN json_extract(NEW."value", '$.type') END = 'authorization_code'
BEGIN
    INSERT INTO "oauthGrantPolicy" ("authorizationCodeId", "userId", "clientId", "originalSessionId", "gcAfter")
    VALUES (NEW."identifier", json_extract(NEW."value", '$.userId'), json_extract(NEW."value", '$.query.client_id'),
        json_extract(NEW."value", '$.sessionId'), NEW."expiresAt");
END;

CREATE TRIGGER "oauthAccessToken_policy_guard" BEFORE INSERT ON "oauthAccessToken"
WHEN NEW."authorizationCodeId" IS NULL
    OR NOT EXISTS (SELECT 1 FROM "user" WHERE "id" = NEW."userId" AND coalesce("banned", 0) = 0 AND "emailVerified" = 1)
    OR EXISTS (SELECT 1 FROM "oauthGrantPolicy" WHERE "authorizationCodeId" = NEW."authorizationCodeId"
        AND ("revokedAt" IS NOT NULL OR "userId" <> NEW."userId" OR "clientId" <> NEW."clientId"))
    OR (NOT EXISTS (SELECT 1 FROM "oauthGrantPolicy" WHERE "authorizationCodeId" = NEW."authorizationCodeId" AND "activatedAt" IS NOT NULL)
        AND NOT EXISTS (SELECT 1 FROM "session" WHERE "id" = coalesce(NEW."sessionId",
            (SELECT "originalSessionId" FROM "oauthGrantPolicy" WHERE "authorizationCodeId" = NEW."authorizationCodeId"))
            AND "userId" = NEW."userId" AND "oauthRevokedAt" IS NULL AND "expiresAt" > strftime('%Y-%m-%dT%H:%M:%fZ', 'now')))
BEGIN
    SELECT RAISE(ABORT, 'OAUTH_GRANT_UNAVAILABLE');
END;

CREATE TRIGGER "oauthAccessToken_policy_register" AFTER INSERT ON "oauthAccessToken"
BEGIN
    INSERT INTO "oauthGrantPolicy" ("authorizationCodeId", "userId", "clientId", "originalSessionId", "gcAfter", "activatedAt")
    VALUES (NEW."authorizationCodeId", NEW."userId", NEW."clientId", coalesce(NEW."sessionId",
        (SELECT "originalSessionId" FROM "oauthGrantPolicy" WHERE "authorizationCodeId" = NEW."authorizationCodeId")),
        NEW."expiresAt", NEW."createdAt")
    ON CONFLICT ("authorizationCodeId") DO UPDATE SET "gcAfter" = max("gcAfter", excluded."gcAfter"),
        "activatedAt" = coalesce("activatedAt", excluded."activatedAt");
END;

CREATE TRIGGER "oauthRefreshToken_policy_guard" BEFORE INSERT ON "oauthRefreshToken"
WHEN NEW."authorizationCodeId" IS NULL
    OR NOT EXISTS (SELECT 1 FROM "user" WHERE "id" = NEW."userId" AND coalesce("banned", 0) = 0 AND "emailVerified" = 1)
    OR EXISTS (SELECT 1 FROM "oauthGrantPolicy" WHERE "authorizationCodeId" = NEW."authorizationCodeId"
        AND ("revokedAt" IS NOT NULL OR "userId" <> NEW."userId" OR "clientId" <> NEW."clientId"))
    OR (NOT EXISTS (SELECT 1 FROM "oauthGrantPolicy" WHERE "authorizationCodeId" = NEW."authorizationCodeId" AND "activatedAt" IS NOT NULL)
        AND NOT EXISTS (SELECT 1 FROM "session" WHERE "id" = coalesce(NEW."sessionId",
            (SELECT "originalSessionId" FROM "oauthGrantPolicy" WHERE "authorizationCodeId" = NEW."authorizationCodeId"))
            AND "userId" = NEW."userId" AND "oauthRevokedAt" IS NULL AND "expiresAt" > strftime('%Y-%m-%dT%H:%M:%fZ', 'now')))
BEGIN
    SELECT RAISE(ABORT, 'OAUTH_GRANT_UNAVAILABLE');
END;

CREATE TRIGGER "oauthRefreshToken_policy_register" AFTER INSERT ON "oauthRefreshToken"
BEGIN
    INSERT INTO "oauthGrantPolicy" ("authorizationCodeId", "userId", "clientId", "originalSessionId", "gcAfter", "activatedAt")
    VALUES (NEW."authorizationCodeId", NEW."userId", NEW."clientId", coalesce(NEW."sessionId",
        (SELECT "originalSessionId" FROM "oauthGrantPolicy" WHERE "authorizationCodeId" = NEW."authorizationCodeId")),
        NEW."expiresAt", NEW."createdAt")
    ON CONFLICT ("authorizationCodeId") DO UPDATE SET "gcAfter" = max("gcAfter", excluded."gcAfter"),
        "activatedAt" = coalesce("activatedAt", excluded."activatedAt");
END;

CREATE TRIGGER "oauthConsent_account_insert" AFTER INSERT ON "oauthConsent"
WHEN NEW."userId" IS NOT NULL
BEGIN
    INSERT INTO "oauthAccountApplication" ("userId", "clientId", "scopes", "createdAt")
    SELECT c."userId", c."clientId",
        (SELECT json_group_array("value") FROM (
            SELECT DISTINCT j."value" FROM "oauthConsent" other, json_each(other."scopes") j
            WHERE other."userId" = NEW."userId" AND other."clientId" = NEW."clientId" ORDER BY j."value"
        )), max(coalesce(c."updatedAt", c."createdAt"))
    FROM "oauthConsent" c WHERE c."userId" = NEW."userId" AND c."clientId" = NEW."clientId"
    GROUP BY c."userId", c."clientId"
    ON CONFLICT ("userId", "clientId") DO UPDATE SET "scopes" = excluded."scopes", "createdAt" = excluded."createdAt";
END;

CREATE TRIGGER "oauthConsent_account_update" AFTER UPDATE ON "oauthConsent"
BEGIN
    DELETE FROM "oauthAccountApplication" WHERE "userId" = OLD."userId" AND "clientId" = OLD."clientId"
        AND NOT EXISTS (SELECT 1 FROM "oauthConsent" WHERE "userId" = OLD."userId" AND "clientId" = OLD."clientId");
    INSERT INTO "oauthAccountApplication" ("userId", "clientId", "scopes", "createdAt")
    SELECT c."userId", c."clientId",
        (SELECT json_group_array("value") FROM (
            SELECT DISTINCT j."value" FROM "oauthConsent" other, json_each(other."scopes") j
            WHERE other."userId" = OLD."userId" AND other."clientId" = OLD."clientId" ORDER BY j."value"
        )), max(coalesce(c."updatedAt", c."createdAt"))
    FROM "oauthConsent" c WHERE c."userId" = OLD."userId" AND c."clientId" = OLD."clientId"
    GROUP BY c."userId", c."clientId"
    ON CONFLICT ("userId", "clientId") DO UPDATE SET "scopes" = excluded."scopes", "createdAt" = excluded."createdAt";
    INSERT INTO "oauthAccountApplication" ("userId", "clientId", "scopes", "createdAt")
    SELECT c."userId", c."clientId",
        (SELECT json_group_array("value") FROM (
            SELECT DISTINCT j."value" FROM "oauthConsent" other, json_each(other."scopes") j
            WHERE other."userId" = NEW."userId" AND other."clientId" = NEW."clientId" ORDER BY j."value"
        )), max(coalesce(c."updatedAt", c."createdAt"))
    FROM "oauthConsent" c WHERE c."userId" = NEW."userId" AND c."clientId" = NEW."clientId"
    GROUP BY c."userId", c."clientId"
    ON CONFLICT ("userId", "clientId") DO UPDATE SET "scopes" = excluded."scopes", "createdAt" = excluded."createdAt";
END;

CREATE TRIGGER "browser_session_deleted" BEFORE DELETE ON "session"
BEGIN
    UPDATE "browserAccount" SET "sessionId" = NULL, "slot" = NULL WHERE "sessionId" = OLD."id";
END;

CREATE TRIGGER "browser_password_changed" AFTER UPDATE OF "password" ON "account"
WHEN OLD."password" IS NOT NEW."password"
BEGIN
    DELETE FROM "browserAuthFlow" WHERE "userId" = NEW."userId" OR "targetUserId" = NEW."userId";
END;

CREATE TRIGGER "verification_api_grant_scope" AFTER INSERT ON "verification"
WHEN CASE WHEN json_valid(NEW."value") THEN json_extract(NEW."value", '$.type') END = 'authorization_code'
    AND json_type(NEW."value", '$.query.resource') IN ('text', 'array')
BEGIN
    INSERT INTO "apiGrantScope" ("authorizationCodeId", "scopes", "resources") VALUES (
        NEW."identifier", trim(json_extract(NEW."value", '$.query.scope')),
        CASE WHEN json_type(NEW."value", '$.query.resource') = 'array' THEN json_extract(NEW."value", '$.query.resource')
            ELSE json_array(json_extract(NEW."value", '$.query.resource')) END
    );
END;

CREATE TRIGGER "apiPermission_limit" BEFORE INSERT ON "apiPermission"
WHEN (SELECT COUNT(*) FROM "apiPermission" WHERE "resourceId" = NEW."resourceId") >= 100 OR (SELECT COUNT(*) FROM "apiPermission") >= 1000
BEGIN SELECT RAISE(ABORT, 'ACCESS_LIMIT'); END;

CREATE TRIGGER "apiRolePermission_revoke" BEFORE DELETE ON "apiRolePermission"
BEGIN
    UPDATE "oauthGrantPolicy" SET "revokedAt" = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
    WHERE "revokedAt" IS NULL AND "userId" IN (SELECT "userId" FROM "apiUserRole" WHERE "roleId" = OLD."roleId")
        AND "authorizationCodeId" IN (SELECT g."authorizationCodeId" FROM "apiGrantScope" g
            WHERE instr(' ' || g."scopes" || ' ', ' ' || (SELECT "scope" FROM "apiPermission" WHERE "id" = OLD."permissionId") || ' ') > 0);
END;

CREATE TRIGGER "apiPermission_revoke" BEFORE DELETE ON "apiPermission"
BEGIN
    UPDATE "oauthGrantPolicy" SET "revokedAt" = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
    WHERE "revokedAt" IS NULL AND "authorizationCodeId" IN (SELECT "authorizationCodeId" FROM "apiGrantScope" WHERE instr(' ' || "scopes" || ' ', ' ' || OLD."scope" || ' ') > 0);
END;

CREATE TRIGGER "apiResource_disabled_revoke" AFTER UPDATE OF "disabled" ON "oauthResource"
WHEN NEW."disabled" = 1
BEGIN
    UPDATE "oauthGrantPolicy" SET "revokedAt" = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
    WHERE "revokedAt" IS NULL AND "authorizationCodeId" IN (SELECT g."authorizationCodeId" FROM "apiGrantScope" g, json_each(g."resources") r WHERE r.value = NEW."identifier");
END;

CREATE TRIGGER "apiResource_deleted_revoke" BEFORE DELETE ON "oauthResource"
BEGIN
    UPDATE "oauthGrantPolicy" SET "revokedAt" = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
    WHERE "revokedAt" IS NULL AND "authorizationCodeId" IN (SELECT g."authorizationCodeId" FROM "apiGrantScope" g, json_each(g."resources") r WHERE r.value = OLD."identifier");
END;

CREATE TRIGGER "apiAccessWrite_authorize" BEFORE INSERT ON "apiAccessWrite"
BEGIN
    SELECT CASE WHEN NOT EXISTS (
        SELECT 1 FROM "session" s JOIN "user" u ON u."id" = s."userId"
        WHERE s."id" = NEW."sessionId" AND u."id" = NEW."userId" AND u."role" = 'admin'
        AND u."emailVerified" = 1 AND coalesce(u."banned", 0) = 0 AND s."oauthRevokedAt" IS NULL
        AND s."expiresAt" > strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
    ) THEN RAISE(ABORT, 'ACCESS_MANAGEMENT_FORBIDDEN') END;
END;

CREATE TRIGGER "apiPermission_immutable" BEFORE UPDATE OF "scope", "resourceId" ON "apiPermission"
WHEN OLD."scope" IS NOT NEW."scope" OR OLD."resourceId" IS NOT NEW."resourceId"
BEGIN SELECT RAISE(ABORT, 'ACCESS_IDENTIFIER_IMMUTABLE'); END;

CREATE TRIGGER "oauthResource_identifier_immutable" BEFORE UPDATE OF "identifier" ON "oauthResource"
WHEN OLD."identifier" IS NOT NEW."identifier"
BEGIN SELECT RAISE(ABORT, 'ACCESS_IDENTIFIER_IMMUTABLE'); END;

CREATE TRIGGER "apiPermission_created" AFTER INSERT ON "apiPermission"
BEGIN
    UPDATE "oauthResource" SET "allowedScopes" = (
        SELECT json_group_array("scope") FROM (
            SELECT value AS "scope" FROM json_each('["openid","profile","email","offline_access"]')
            UNION SELECT "scope" FROM "apiPermission" WHERE "resourceId" = NEW."resourceId"
        )
    ) WHERE "id" = NEW."resourceId";
    UPDATE "oauthClient" SET "scopes" = (
        SELECT json_group_array(value) FROM (SELECT value FROM json_each("oauthClient"."scopes") UNION SELECT NEW."scope")
    ), "managementUserId" = (SELECT "userId" FROM "apiAccessWrite" WHERE "id" = 'access'),
    "managementSessionId" = (SELECT "sessionId" FROM "apiAccessWrite" WHERE "id" = 'access'), "managementAdministrator" = 1
    WHERE "clientId" IN (SELECT "clientId" FROM "oauthClientResource" WHERE "resourceId" = (SELECT "identifier" FROM "oauthResource" WHERE "id" = NEW."resourceId"));
END;

CREATE TRIGGER "apiPermission_removed" AFTER DELETE ON "apiPermission"
BEGIN
    UPDATE "oauthResource" SET "allowedScopes" = (
        SELECT json_group_array("scope") FROM (
            SELECT value AS "scope" FROM json_each('["openid","profile","email","offline_access"]')
            UNION SELECT "scope" FROM "apiPermission" WHERE "resourceId" = OLD."resourceId"
        )
    ) WHERE "id" = OLD."resourceId";
    UPDATE "oauthClient" SET "scopes" = (SELECT json_group_array(value) FROM json_each("oauthClient"."scopes") WHERE value <> OLD."scope"),
    "managementUserId" = (SELECT "userId" FROM "apiAccessWrite" WHERE "id" = 'access'),
    "managementSessionId" = (SELECT "sessionId" FROM "apiAccessWrite" WHERE "id" = 'access'), "managementAdministrator" = 1
    WHERE "clientId" IN (SELECT "clientId" FROM "oauthClientResource" WHERE "resourceId" = (SELECT "identifier" FROM "oauthResource" WHERE "id" = OLD."resourceId"));
END;

CREATE TRIGGER "apiResource_linked" AFTER INSERT ON "oauthClientResource"
BEGIN
    UPDATE "oauthClient" SET "scopes" = (
        SELECT json_group_array(value) FROM (SELECT value FROM json_each("oauthClient"."scopes")
            UNION SELECT "scope" FROM "apiPermission" WHERE "resourceId" = (SELECT "id" FROM "oauthResource" WHERE "identifier" = NEW."resourceId"))
    ), "managementUserId" = (SELECT "userId" FROM "apiAccessWrite" WHERE "id" = 'access'),
    "managementSessionId" = (SELECT "sessionId" FROM "apiAccessWrite" WHERE "id" = 'access'), "managementAdministrator" = 1
    WHERE "clientId" = NEW."clientId" AND EXISTS (SELECT 1 FROM "apiPermission" WHERE "resourceId" = (SELECT "id" FROM "oauthResource" WHERE "identifier" = NEW."resourceId"));
END;

CREATE TRIGGER "apiClient_scopes_project" AFTER UPDATE OF "scopes" ON "oauthClient"
WHEN EXISTS (
    SELECT 1 FROM "apiPermission" p JOIN "oauthResource" r ON r."id" = p."resourceId"
    JOIN "oauthClientResource" link ON link."resourceId" = r."identifier"
    WHERE link."clientId" = NEW."clientId" AND p."scope" NOT IN (SELECT value FROM json_each(NEW."scopes"))
)
BEGIN
    UPDATE "oauthClient" SET "scopes" = (
        SELECT json_group_array(value) FROM (
            SELECT value FROM json_each(NEW."scopes")
            UNION SELECT p."scope" AS value FROM "apiPermission" p JOIN "oauthResource" r ON r."id" = p."resourceId"
                JOIN "oauthClientResource" link ON link."resourceId" = r."identifier" WHERE link."clientId" = NEW."clientId"
        )
    ) WHERE "clientId" = NEW."clientId";
END;

CREATE TRIGGER "machine_resource_update" BEFORE UPDATE ON "oauthResource"
WHEN OLD."id" = 'loginflare-management'
BEGIN SELECT RAISE(ABORT, 'MACHINE_SYSTEM_RESOURCE'); END;

CREATE TRIGGER "machine_resource_delete" BEFORE DELETE ON "oauthResource"
WHEN OLD."id" = 'loginflare-management'
BEGIN SELECT RAISE(ABORT, 'MACHINE_SYSTEM_RESOURCE'); END;

CREATE TRIGGER "machine_permission_reserved" BEFORE INSERT ON "apiPermission"
WHEN NEW."scope" LIKE 'management:%' OR NEW."resourceId" = 'loginflare-management'
BEGIN SELECT RAISE(ABORT, 'MACHINE_SYSTEM_RESOURCE'); END;

CREATE TRIGGER "machine_app_limit" BEFORE INSERT ON "machineApp"
WHEN (SELECT COUNT(*) FROM "machineApp") >= 500
BEGIN SELECT RAISE(ABORT, 'MACHINE_LIMIT'); END;

CREATE TRIGGER "machine_role_limit" BEFORE INSERT ON "machineRole"
WHEN (SELECT COUNT(*) FROM "machineRole") >= 200
BEGIN SELECT RAISE(ABORT, 'MACHINE_LIMIT'); END;

CREATE TRIGGER "machineWrite_authorize" BEFORE INSERT ON "machineWrite"
BEGIN
    SELECT CASE WHEN NEW."scope" = 'management:users:write' AND (NEW."targetUserId" IS NULL OR NOT EXISTS (
        SELECT 1 FROM "user" WHERE "id" = NEW."targetUserId" AND coalesce("role", 'user') <> 'admin'
    )) THEN RAISE(ABORT, 'MACHINE_ACCESS_REVOKED') END;
    SELECT CASE WHEN NEW."expiresAt" <= unixepoch() OR NOT EXISTS (
        SELECT 1 FROM "machineApp" m JOIN "oauthClient" c ON c."clientId" = m."clientId"
        JOIN "machineScope" s ON s."clientId" = m."clientId"
        JOIN "oauthClientResource" link ON link."clientId" = m."clientId" AND link."resourceId" = s."resource"
        JOIN "oauthResource" r ON r."identifier" = s."resource"
        WHERE m."clientId" = NEW."clientId" AND m."version" = NEW."version" AND coalesce(c."disabled", 0) = 0
        AND c."referenceId" = 'loginflare' AND coalesce(r."disabled", 0) = 0
        AND s."resource" = 'urn:loginflare:management' AND s."scope" = NEW."scope"
        AND NEW."scope" IN (SELECT value FROM json_each(c."clientCredentialsScopes"))
    ) THEN RAISE(ABORT, 'MACHINE_ACCESS_REVOKED') END;
END;

CREATE TRIGGER "machineAppRole_insert_projection" AFTER INSERT ON "machineAppRole"
BEGIN
    UPDATE "machineApp" SET "version" = "version" + 1 WHERE "clientId" = NEW."clientId";
    UPDATE "oauthClient" SET "clientCredentialsScopes" = (SELECT json_group_array("scope") FROM (SELECT DISTINCT "scope" FROM "machineScope" WHERE "clientId" = "oauthClient"."clientId" ORDER BY "scope")),
        "managementUserId" = NULL, "managementSessionId" = NULL, "managementAdministrator" = 1
    WHERE "clientId" IN (SELECT "clientId" FROM "machineApp" WHERE "clientId" = NEW."clientId");
    DELETE FROM "oauthClientResource" WHERE "clientId" IN (SELECT "clientId" FROM "machineApp" WHERE "clientId" = NEW."clientId")
        AND "resourceId" NOT IN (SELECT "resource" FROM "machineScope" WHERE "clientId" = "oauthClientResource"."clientId");
    INSERT OR IGNORE INTO "oauthClientResource" ("id", "clientId", "resourceId", "createdAt")
        SELECT lower(hex(randomblob(16))), s."clientId", s."resource", strftime('%Y-%m-%dT%H:%M:%fZ', 'now') FROM "machineScope" s
        WHERE s."clientId" IN (SELECT "clientId" FROM "machineApp" WHERE "clientId" = NEW."clientId");
END;

CREATE TRIGGER "machineAppRole_delete_projection" AFTER DELETE ON "machineAppRole"
BEGIN
    UPDATE "machineApp" SET "version" = "version" + 1 WHERE "clientId" = OLD."clientId";
    UPDATE "oauthClient" SET "clientCredentialsScopes" = (SELECT json_group_array("scope") FROM (SELECT DISTINCT "scope" FROM "machineScope" WHERE "clientId" = "oauthClient"."clientId" ORDER BY "scope")),
        "managementUserId" = NULL, "managementSessionId" = NULL, "managementAdministrator" = 1
    WHERE "clientId" IN (SELECT "clientId" FROM "machineApp" WHERE "clientId" = OLD."clientId");
    DELETE FROM "oauthClientResource" WHERE "clientId" IN (SELECT "clientId" FROM "machineApp" WHERE "clientId" = OLD."clientId")
        AND "resourceId" NOT IN (SELECT "resource" FROM "machineScope" WHERE "clientId" = "oauthClientResource"."clientId");
    INSERT OR IGNORE INTO "oauthClientResource" ("id", "clientId", "resourceId", "createdAt")
        SELECT lower(hex(randomblob(16))), s."clientId", s."resource", strftime('%Y-%m-%dT%H:%M:%fZ', 'now') FROM "machineScope" s
        WHERE s."clientId" IN (SELECT "clientId" FROM "machineApp" WHERE "clientId" = OLD."clientId");
END;

CREATE TRIGGER "machineRolePermission_insert_projection" AFTER INSERT ON "machineRolePermission"
BEGIN
    UPDATE "machineApp" SET "version" = "version" + 1 WHERE "clientId" IN (SELECT "clientId" FROM "machineAppRole" WHERE "roleId" = NEW."roleId");
    UPDATE "oauthClient" SET "clientCredentialsScopes" = (SELECT json_group_array("scope") FROM (SELECT DISTINCT "scope" FROM "machineScope" WHERE "clientId" = "oauthClient"."clientId" ORDER BY "scope")),
        "managementUserId" = NULL, "managementSessionId" = NULL, "managementAdministrator" = 1
    WHERE "clientId" IN (SELECT "clientId" FROM "machineApp" WHERE "clientId" IN (SELECT "clientId" FROM "machineAppRole" WHERE "roleId" = NEW."roleId"));
    DELETE FROM "oauthClientResource" WHERE "clientId" IN (SELECT "clientId" FROM "machineApp" WHERE "clientId" IN (SELECT "clientId" FROM "machineAppRole" WHERE "roleId" = NEW."roleId"))
        AND "resourceId" NOT IN (SELECT "resource" FROM "machineScope" WHERE "clientId" = "oauthClientResource"."clientId");
    INSERT OR IGNORE INTO "oauthClientResource" ("id", "clientId", "resourceId", "createdAt")
        SELECT lower(hex(randomblob(16))), s."clientId", s."resource", strftime('%Y-%m-%dT%H:%M:%fZ', 'now') FROM "machineScope" s
        WHERE s."clientId" IN (SELECT "clientId" FROM "machineApp" WHERE "clientId" IN (SELECT "clientId" FROM "machineAppRole" WHERE "roleId" = NEW."roleId"));
END;

CREATE TRIGGER "machineRolePermission_delete_projection" AFTER DELETE ON "machineRolePermission"
BEGIN
    UPDATE "machineApp" SET "version" = "version" + 1 WHERE "clientId" IN (SELECT "clientId" FROM "machineAppRole" WHERE "roleId" = OLD."roleId");
    UPDATE "oauthClient" SET "clientCredentialsScopes" = (SELECT json_group_array("scope") FROM (SELECT DISTINCT "scope" FROM "machineScope" WHERE "clientId" = "oauthClient"."clientId" ORDER BY "scope")),
        "managementUserId" = NULL, "managementSessionId" = NULL, "managementAdministrator" = 1
    WHERE "clientId" IN (SELECT "clientId" FROM "machineApp" WHERE "clientId" IN (SELECT "clientId" FROM "machineAppRole" WHERE "roleId" = OLD."roleId"));
    DELETE FROM "oauthClientResource" WHERE "clientId" IN (SELECT "clientId" FROM "machineApp" WHERE "clientId" IN (SELECT "clientId" FROM "machineAppRole" WHERE "roleId" = OLD."roleId"))
        AND "resourceId" NOT IN (SELECT "resource" FROM "machineScope" WHERE "clientId" = "oauthClientResource"."clientId");
    INSERT OR IGNORE INTO "oauthClientResource" ("id", "clientId", "resourceId", "createdAt")
        SELECT lower(hex(randomblob(16))), s."clientId", s."resource", strftime('%Y-%m-%dT%H:%M:%fZ', 'now') FROM "machineScope" s
        WHERE s."clientId" IN (SELECT "clientId" FROM "machineApp" WHERE "clientId" IN (SELECT "clientId" FROM "machineAppRole" WHERE "roleId" = OLD."roleId"));
END;

CREATE TRIGGER "machineRoleManagementScope_insert_projection" AFTER INSERT ON "machineRoleManagementScope"
BEGIN
    UPDATE "machineApp" SET "version" = "version" + 1 WHERE "clientId" IN (SELECT "clientId" FROM "machineAppRole" WHERE "roleId" = NEW."roleId");
    UPDATE "oauthClient" SET "clientCredentialsScopes" = (SELECT json_group_array("scope") FROM (SELECT DISTINCT "scope" FROM "machineScope" WHERE "clientId" = "oauthClient"."clientId" ORDER BY "scope")),
        "managementUserId" = NULL, "managementSessionId" = NULL, "managementAdministrator" = 1
    WHERE "clientId" IN (SELECT "clientId" FROM "machineApp" WHERE "clientId" IN (SELECT "clientId" FROM "machineAppRole" WHERE "roleId" = NEW."roleId"));
    DELETE FROM "oauthClientResource" WHERE "clientId" IN (SELECT "clientId" FROM "machineApp" WHERE "clientId" IN (SELECT "clientId" FROM "machineAppRole" WHERE "roleId" = NEW."roleId"))
        AND "resourceId" NOT IN (SELECT "resource" FROM "machineScope" WHERE "clientId" = "oauthClientResource"."clientId");
    INSERT OR IGNORE INTO "oauthClientResource" ("id", "clientId", "resourceId", "createdAt")
        SELECT lower(hex(randomblob(16))), s."clientId", s."resource", strftime('%Y-%m-%dT%H:%M:%fZ', 'now') FROM "machineScope" s
        WHERE s."clientId" IN (SELECT "clientId" FROM "machineApp" WHERE "clientId" IN (SELECT "clientId" FROM "machineAppRole" WHERE "roleId" = NEW."roleId"));
END;

CREATE TRIGGER "machineRoleManagementScope_delete_projection" AFTER DELETE ON "machineRoleManagementScope"
BEGIN
    UPDATE "machineApp" SET "version" = "version" + 1 WHERE "clientId" IN (SELECT "clientId" FROM "machineAppRole" WHERE "roleId" = OLD."roleId");
    UPDATE "oauthClient" SET "clientCredentialsScopes" = (SELECT json_group_array("scope") FROM (SELECT DISTINCT "scope" FROM "machineScope" WHERE "clientId" = "oauthClient"."clientId" ORDER BY "scope")),
        "managementUserId" = NULL, "managementSessionId" = NULL, "managementAdministrator" = 1
    WHERE "clientId" IN (SELECT "clientId" FROM "machineApp" WHERE "clientId" IN (SELECT "clientId" FROM "machineAppRole" WHERE "roleId" = OLD."roleId"));
    DELETE FROM "oauthClientResource" WHERE "clientId" IN (SELECT "clientId" FROM "machineApp" WHERE "clientId" IN (SELECT "clientId" FROM "machineAppRole" WHERE "roleId" = OLD."roleId"))
        AND "resourceId" NOT IN (SELECT "resource" FROM "machineScope" WHERE "clientId" = "oauthClientResource"."clientId");
    INSERT OR IGNORE INTO "oauthClientResource" ("id", "clientId", "resourceId", "createdAt")
        SELECT lower(hex(randomblob(16))), s."clientId", s."resource", strftime('%Y-%m-%dT%H:%M:%fZ', 'now') FROM "machineScope" s
        WHERE s."clientId" IN (SELECT "clientId" FROM "machineApp" WHERE "clientId" IN (SELECT "clientId" FROM "machineAppRole" WHERE "roleId" = OLD."roleId"));
END;

CREATE TRIGGER "machine_client_revoke" AFTER UPDATE OF "disabled", "clientSecret" ON "oauthClient"
WHEN NEW."disabled" IS NOT OLD."disabled" OR NEW."clientSecret" IS NOT OLD."clientSecret"
BEGIN UPDATE "machineApp" SET "version" = "version" + 1 WHERE "clientId" = NEW."clientId"; END;

CREATE TRIGGER "machine_resource_revoke" AFTER UPDATE OF "disabled", "allowedScopes" ON "oauthResource"
WHEN NEW."disabled" IS NOT OLD."disabled" OR NEW."allowedScopes" IS NOT OLD."allowedScopes"
BEGIN UPDATE "machineApp" SET "version" = "version" + 1 WHERE "clientId" IN (SELECT "clientId" FROM "oauthClientResource" WHERE "resourceId" = NEW."identifier"); END;

CREATE TRIGGER "machine_link_revoke" BEFORE DELETE ON "oauthClientResource"
BEGIN UPDATE "machineApp" SET "version" = "version" + 1 WHERE "clientId" = OLD."clientId"; END;

CREATE TRIGGER "oauthClient_management_create" BEFORE INSERT ON "oauthClient"
WHEN NEW."ownerId" IS NOT NULL OR NEW."managementUserId" IS NOT NULL OR EXISTS (SELECT 1 FROM "machineWrite")
BEGIN
    SELECT CASE WHEN NOT (
        EXISTS (
            SELECT 1 FROM "user" u JOIN "session" s ON s."userId" = u."id"
            WHERE u."id" = NEW."managementUserId" AND s."id" = NEW."managementSessionId"
            AND u."emailVerified" = 1 AND coalesce(u."banned", 0) = 0 AND s."oauthRevokedAt" IS NULL
            AND s."expiresAt" > strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
            AND ((NEW."managementAdministrator" = 1 AND u."role" = 'admin' AND NEW."ownerId" IS NULL)
                OR (NEW."managementAdministrator" = 0 AND NEW."ownerId" = u."id"))
        ) OR (NEW."ownerId" IS NULL AND NEW."managementUserId" IS NULL
            AND EXISTS (SELECT 1 FROM "machineWrite" WHERE "scope" = 'management:applications:write'))
    ) THEN RAISE(ABORT, 'APPLICATION_ACCESS_REVOKED') END;
    SELECT CASE WHEN NEW."ownerDisabled" <> 0 OR NEW."adminSuspended" <> 0 OR coalesce(NEW."disabled", 0) <> 0
        THEN RAISE(ABORT, 'APPLICATION_STATUS_CONFLICT') END;
END;

CREATE TRIGGER "oauthClient_management_update" BEFORE UPDATE ON "oauthClient"
WHEN NEW."ownerId" IS NOT NULL OR NEW."managementUserId" IS NOT NULL OR EXISTS (SELECT 1 FROM "machineWrite")
BEGIN
    SELECT CASE WHEN NEW."managementAdministrator" = 0 AND OLD."adminSuspended" = 1
        THEN RAISE(ABORT, 'APPLICATION_SUSPENDED') END;
    SELECT CASE WHEN NOT (
        EXISTS (
            SELECT 1 FROM "user" u JOIN "session" s ON s."userId" = u."id"
            WHERE u."id" = NEW."managementUserId" AND s."id" = NEW."managementSessionId"
            AND u."emailVerified" = 1 AND coalesce(u."banned", 0) = 0 AND s."oauthRevokedAt" IS NULL
            AND s."expiresAt" > strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
            AND ((NEW."managementAdministrator" = 1 AND u."role" = 'admin' AND NEW."ownerDisabled" = OLD."ownerDisabled")
                OR (NEW."managementAdministrator" = 0 AND OLD."ownerId" = u."id" AND NEW."adminSuspended" = OLD."adminSuspended"))
        ) OR (NEW."managementUserId" IS NULL AND NEW."ownerDisabled" = OLD."ownerDisabled"
            AND EXISTS (SELECT 1 FROM "machineWrite" WHERE "scope" IN ('management:applications:write', 'management:resources:write')))
    ) THEN RAISE(ABORT, 'APPLICATION_ACCESS_REVOKED') END;
    SELECT CASE WHEN coalesce(NEW."disabled", 0) <> (NEW."ownerDisabled" OR NEW."adminSuspended")
        THEN RAISE(ABORT, 'APPLICATION_STATUS_CONFLICT') END;
END;

CREATE TRIGGER "accountDeletion_accepted_audit" AFTER INSERT ON "accountDeletion"
BEGIN
    INSERT INTO "auditLog" ("id", "event", "outcome", "actorUserId", "targetUserId", "targetType", "targetId", "requestId", "createdAt", "expiresAt")
    VALUES ('requested:' || NEW."id", 'account.deletion_requested', 'success', NEW."userId", NEW."userId", 'accountDeletion', NEW."id", NEW."id",
        strftime('%Y-%m-%dT%H:%M:%fZ', NEW."requestedAt" / 1000.0, 'unixepoch'), NEW."requestedAt" + 7776000000);
END;

CREATE TRIGGER "accountDeletion_completed_audit" AFTER UPDATE OF "status" ON "accountDeletion"
WHEN OLD."status" = 'pending' AND NEW."status" = 'complete'
BEGIN
    INSERT INTO "auditLog" ("id", "event", "outcome", "targetUserId", "targetType", "targetId", "requestId", "createdAt", "expiresAt")
    VALUES ('completed:' || NEW."id", 'account.deleted', 'success', NEW."userId", 'accountDeletion', NEW."id", NEW."id",
        strftime('%Y-%m-%dT%H:%M:%fZ', NEW."completedAt" / 1000.0, 'unixepoch'), NEW."expiresAt");
END;

CREATE TRIGGER "user_suspend_oauth_grants" AFTER UPDATE OF "banned" ON "user"
WHEN NEW."banned" = 1 AND NEW."deletionRequestedAt" IS NULL
BEGIN
    UPDATE "session" SET "oauthRevokedAt" = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
        WHERE "userId" = NEW."id" AND "oauthRevokedAt" IS NULL;
    UPDATE "oauthGrantPolicy" SET "revokedAt" = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
        WHERE "userId" = NEW."id" AND "revokedAt" IS NULL;
END;

CREATE TRIGGER "social_account_suspended" AFTER UPDATE OF "banned" ON "user"
WHEN NEW."banned" = 1 AND NEW."deletionRequestedAt" IS NULL
BEGIN
    DELETE FROM "verification" WHERE "identifier" LIKE '2fa-%' AND "value" = NEW."id";
    DELETE FROM "verification" WHERE "identifier" LIKE 'social-mfa:%' AND "value" IN (SELECT "id" FROM "socialFlow" WHERE "userId" = NEW."id");
    DELETE FROM "socialFlow" WHERE "userId" = NEW."id";
    DELETE FROM "securityProof" WHERE "userId" = NEW."id";
END;

CREATE TRIGGER "browser_account_suspended" AFTER UPDATE OF "banned" ON "user"
WHEN NEW."banned" = 1 AND NEW."deletionRequestedAt" IS NULL
BEGIN DELETE FROM "browserAuthFlow" WHERE "userId" = NEW."id" OR "targetUserId" = NEW."id"; END;

CREATE TRIGGER "apiClient_disabled_revoke" AFTER UPDATE OF "disabled" ON "oauthClient"
WHEN NEW."disabled" = 1 AND NOT EXISTS (SELECT 1 FROM "accountDeletion" WHERE "userId" = NEW."ownerId" AND "status" = 'pending')
BEGIN
    UPDATE "oauthGrantPolicy" SET "revokedAt" = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
    WHERE "clientId" = NEW."clientId" AND "revokedAt" IS NULL AND "authorizationCodeId" IN (SELECT "authorizationCodeId" FROM "apiGrantScope");
END;

CREATE TRIGGER "user_deletion_frozen" BEFORE UPDATE ON "user"
WHEN OLD."deletionRequestedAt" IS NOT NULL
BEGIN SELECT RAISE(ABORT, 'ACCOUNT_DELETION_PENDING'); END;

CREATE TRIGGER "session_deletion_insert" BEFORE INSERT ON "session"
WHEN EXISTS (SELECT 1 FROM "user" WHERE "id" = NEW."userId" AND "deletionRequestedAt" IS NOT NULL)
BEGIN SELECT RAISE(ABORT, 'ACCOUNT_DELETION_PENDING'); END;

CREATE TRIGGER "session_deletion_update" BEFORE UPDATE ON "session"
WHEN EXISTS (SELECT 1 FROM "user" WHERE "id" = NEW."userId" AND "deletionRequestedAt" IS NOT NULL)
BEGIN SELECT RAISE(ABORT, 'ACCOUNT_DELETION_PENDING'); END;

CREATE TRIGGER "account_deletion_insert" BEFORE INSERT ON "account"
WHEN EXISTS (SELECT 1 FROM "user" WHERE "id" = NEW."userId" AND "deletionRequestedAt" IS NOT NULL)
BEGIN SELECT RAISE(ABORT, 'ACCOUNT_DELETION_PENDING'); END;

CREATE TRIGGER "account_deletion_update" BEFORE UPDATE ON "account"
WHEN EXISTS (SELECT 1 FROM "user" WHERE "id" = NEW."userId" AND "deletionRequestedAt" IS NOT NULL)
BEGIN SELECT RAISE(ABORT, 'ACCOUNT_DELETION_PENDING'); END;

CREATE TRIGGER "email_deletion_insert" BEFORE INSERT ON "userEmail"
WHEN EXISTS (SELECT 1 FROM "user" WHERE "id" = NEW."userId" AND "deletionRequestedAt" IS NOT NULL)
BEGIN SELECT RAISE(ABORT, 'ACCOUNT_DELETION_PENDING'); END;

CREATE TRIGGER "email_deletion_update" BEFORE UPDATE ON "userEmail"
WHEN EXISTS (SELECT 1 FROM "user" WHERE "id" = NEW."userId" AND "deletionRequestedAt" IS NOT NULL)
BEGIN SELECT RAISE(ABORT, 'ACCOUNT_DELETION_PENDING'); END;

CREATE TRIGGER "client_deletion_frozen" BEFORE UPDATE ON "oauthClient"
WHEN EXISTS (SELECT 1 FROM "user" WHERE "id" = OLD."ownerId" AND "deletionRequestedAt" IS NOT NULL)
BEGIN SELECT RAISE(ABORT, 'ACCOUNT_DELETION_PENDING'); END;

CREATE TRIGGER "client_deletion_insert" BEFORE INSERT ON "oauthClient"
WHEN EXISTS (SELECT 1 FROM "user" WHERE ("id" = NEW."ownerId" OR "id" = NEW."userId") AND "deletionRequestedAt" IS NOT NULL)
BEGIN SELECT RAISE(ABORT, 'ACCOUNT_DELETION_PENDING'); END;

CREATE TRIGGER "access_deletion_client" BEFORE INSERT ON "oauthAccessToken"
WHEN EXISTS (SELECT 1 FROM "oauthClient" c JOIN "user" u ON u."id" = c."ownerId" WHERE c."clientId" = NEW."clientId" AND u."deletionRequestedAt" IS NOT NULL)
BEGIN SELECT RAISE(ABORT, 'ACCOUNT_DELETION_PENDING'); END;

CREATE TRIGGER "refresh_deletion_client" BEFORE INSERT ON "oauthRefreshToken"
WHEN EXISTS (SELECT 1 FROM "oauthClient" c JOIN "user" u ON u."id" = c."ownerId" WHERE c."clientId" = NEW."clientId" AND u."deletionRequestedAt" IS NOT NULL)
BEGIN SELECT RAISE(ABORT, 'ACCOUNT_DELETION_PENDING'); END;

CREATE TRIGGER "user_email_invalidate_proofs" AFTER UPDATE OF "email", "banned" ON "user"
WHEN NEW."deletionRequestedAt" IS NULL AND (NEW."email" <> OLD."email" OR coalesce(NEW."banned", 0) <> coalesce(OLD."banned", 0))
BEGIN
    DELETE FROM "emailChallenge" WHERE "userId" = NEW."id";
    DELETE FROM "verification" WHERE "value" = NEW."id" AND "identifier" LIKE 'reset-password:%';
END;

CREATE TRIGGER "apiResource_unlinked" AFTER DELETE ON "oauthClientResource"
WHEN NOT EXISTS (SELECT 1 FROM "oauthClient" c JOIN "user" u ON u."id" = c."ownerId" WHERE c."clientId" = OLD."clientId" AND u."deletionRequestedAt" IS NOT NULL)
BEGIN
    UPDATE "oauthClient" SET "scopes" = (
        SELECT json_group_array(value) FROM json_each("oauthClient"."scopes")
        WHERE value NOT IN (SELECT "scope" FROM "apiPermission" WHERE "resourceId" = (SELECT "id" FROM "oauthResource" WHERE "identifier" = OLD."resourceId"))
    ), "managementUserId" = (SELECT "userId" FROM "apiAccessWrite" WHERE "id" = 'access'),
    "managementSessionId" = (SELECT "sessionId" FROM "apiAccessWrite" WHERE "id" = 'access'), "managementAdministrator" = 1
    WHERE "clientId" = OLD."clientId" AND EXISTS (SELECT 1 FROM "apiPermission" WHERE "resourceId" = (SELECT "id" FROM "oauthResource" WHERE "identifier" = OLD."resourceId"));
END;

CREATE TRIGGER "consent_deletion_insert" BEFORE INSERT ON "oauthConsent"
WHEN EXISTS (SELECT 1 FROM "user" WHERE "id" = NEW."userId" AND "deletionRequestedAt" IS NOT NULL)
    OR EXISTS (SELECT 1 FROM "oauthClient" c JOIN "user" u ON u."id" = c."ownerId" WHERE c."clientId" = NEW."clientId" AND u."deletionRequestedAt" IS NOT NULL)
BEGIN SELECT RAISE(ABORT, 'ACCOUNT_DELETION_PENDING'); END;

CREATE TRIGGER "consent_deletion_update" BEFORE UPDATE ON "oauthConsent"
WHEN EXISTS (SELECT 1 FROM "user" WHERE "id" = NEW."userId" AND "deletionRequestedAt" IS NOT NULL)
    OR EXISTS (SELECT 1 FROM "oauthClient" c JOIN "user" u ON u."id" = c."ownerId" WHERE c."clientId" = NEW."clientId" AND u."deletionRequestedAt" IS NOT NULL)
BEGIN SELECT RAISE(ABORT, 'ACCOUNT_DELETION_PENDING'); END;

CREATE TRIGGER "link_deletion_insert" BEFORE INSERT ON "oauthClientResource"
WHEN EXISTS (SELECT 1 FROM "oauthClient" c JOIN "user" u ON u."id" = c."ownerId" WHERE c."clientId" = NEW."clientId" AND u."deletionRequestedAt" IS NOT NULL)
BEGIN SELECT RAISE(ABORT, 'ACCOUNT_DELETION_PENDING'); END;

CREATE TRIGGER "verification_deletion_insert" BEFORE INSERT ON "verification"
WHEN EXISTS (SELECT 1 FROM "user" WHERE "id" = NEW."value" AND "deletionRequestedAt" IS NOT NULL)
    OR EXISTS (SELECT 1 FROM "socialFlow" f JOIN "user" u ON u."id" = f."userId" WHERE f."id" = NEW."value" AND u."deletionRequestedAt" IS NOT NULL)
BEGIN SELECT RAISE(ABORT, 'ACCOUNT_DELETION_PENDING'); END;

CREATE TRIGGER "social_deletion_insert" BEFORE INSERT ON "socialFlow"
WHEN EXISTS (SELECT 1 FROM "user" WHERE "id" = NEW."userId" AND "deletionRequestedAt" IS NOT NULL)
BEGIN SELECT RAISE(ABORT, 'ACCOUNT_DELETION_PENDING'); END;

CREATE TRIGGER "social_deletion_update" BEFORE UPDATE ON "socialFlow"
WHEN EXISTS (SELECT 1 FROM "user" WHERE "id" = NEW."userId" AND "deletionRequestedAt" IS NOT NULL)
BEGIN SELECT RAISE(ABORT, 'ACCOUNT_DELETION_PENDING'); END;

CREATE TRIGGER "proof_deletion_insert" BEFORE INSERT ON "securityProof"
WHEN EXISTS (SELECT 1 FROM "user" WHERE "id" = NEW."userId" AND "deletionRequestedAt" IS NOT NULL)
BEGIN SELECT RAISE(ABORT, 'ACCOUNT_DELETION_PENDING'); END;

CREATE TRIGGER "grant_deletion_activation" BEFORE UPDATE OF "activatedAt" ON "oauthGrantPolicy"
WHEN EXISTS (SELECT 1 FROM "user" WHERE "id" = NEW."userId" AND "deletionRequestedAt" IS NOT NULL)
    OR EXISTS (SELECT 1 FROM "oauthClient" c JOIN "user" u ON u."id" = c."ownerId" WHERE c."clientId" = NEW."clientId" AND u."deletionRequestedAt" IS NOT NULL)
BEGIN SELECT RAISE(ABORT, 'ACCOUNT_DELETION_PENDING'); END;

CREATE TRIGGER "browser_flow_deletion_insert" BEFORE INSERT ON "browserAuthFlow"
WHEN EXISTS (SELECT 1 FROM "user" WHERE ("id" = NEW."userId" OR "id" = NEW."targetUserId") AND "deletionRequestedAt" IS NOT NULL)
BEGIN SELECT RAISE(ABORT, 'ACCOUNT_DELETION_PENDING'); END;

CREATE TRIGGER "browser_flow_deletion_update" BEFORE UPDATE ON "browserAuthFlow"
WHEN EXISTS (SELECT 1 FROM "user" WHERE ("id" = NEW."userId" OR "id" = NEW."targetUserId") AND "deletionRequestedAt" IS NOT NULL)
BEGIN SELECT RAISE(ABORT, 'ACCOUNT_DELETION_PENDING'); END;

CREATE TRIGGER "browser_account_deletion_insert" BEFORE INSERT ON "browserAccount"
WHEN EXISTS (SELECT 1 FROM "user" WHERE "id" = NEW."userId" AND "deletionRequestedAt" IS NOT NULL)
BEGIN SELECT RAISE(ABORT, 'ACCOUNT_DELETION_PENDING'); END;

CREATE TRIGGER "apiUserRole_revoke" BEFORE DELETE ON "apiUserRole"
WHEN NOT EXISTS (SELECT 1 FROM "user" WHERE "id" = OLD."userId" AND "deletionRequestedAt" IS NOT NULL)
BEGIN
    UPDATE "oauthGrantPolicy" SET "revokedAt" = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
    WHERE "userId" = OLD."userId" AND "revokedAt" IS NULL AND "authorizationCodeId" IN (SELECT "authorizationCodeId" FROM "apiGrantScope");
END;

CREATE TRIGGER "apiResource_unlinked_revoke" BEFORE DELETE ON "oauthClientResource"
WHEN NOT EXISTS (SELECT 1 FROM "oauthClient" c JOIN "user" u ON u."id" = c."ownerId" WHERE c."clientId" = OLD."clientId" AND u."deletionRequestedAt" IS NOT NULL)
BEGIN
    UPDATE "oauthGrantPolicy" SET "revokedAt" = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
    WHERE "clientId" = OLD."clientId" AND "revokedAt" IS NULL AND "authorizationCodeId" IN (SELECT g."authorizationCodeId" FROM "apiGrantScope" g, json_each(g."resources") r WHERE r.value = OLD."resourceId");
END;

CREATE TRIGGER "oauthConsent_account_delete" AFTER DELETE ON "oauthConsent"
WHEN NOT EXISTS (SELECT 1 FROM "user" WHERE "id" = OLD."userId" AND "deletionRequestedAt" IS NOT NULL)
    AND NOT EXISTS (SELECT 1 FROM "oauthClient" c JOIN "user" u ON u."id" = c."ownerId" WHERE c."clientId" = OLD."clientId" AND u."deletionRequestedAt" IS NOT NULL)
BEGIN
    UPDATE "oauthGrantPolicy" SET "revokedAt" = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
        WHERE "userId" = OLD."userId" AND "clientId" = OLD."clientId" AND "revokedAt" IS NULL;
    DELETE FROM "verification" WHERE "identifier" IN (
        SELECT "authorizationCodeId" FROM "oauthGrantPolicy" WHERE "userId" = OLD."userId" AND "clientId" = OLD."clientId"
    );
    DELETE FROM "oauthAccountApplication" WHERE "userId" = OLD."userId" AND "clientId" = OLD."clientId"
        AND NOT EXISTS (SELECT 1 FROM "oauthConsent" WHERE "userId" = OLD."userId" AND "clientId" = OLD."clientId");
    INSERT INTO "oauthAccountApplication" ("userId", "clientId", "scopes", "createdAt")
    SELECT c."userId", c."clientId",
        (SELECT json_group_array("value") FROM (
            SELECT DISTINCT j."value" FROM "oauthConsent" other, json_each(other."scopes") j
            WHERE other."userId" = OLD."userId" AND other."clientId" = OLD."clientId" ORDER BY j."value"
        )), max(coalesce(c."updatedAt", c."createdAt"))
    FROM "oauthConsent" c WHERE c."userId" = OLD."userId" AND c."clientId" = OLD."clientId"
    GROUP BY c."userId", c."clientId"
    ON CONFLICT ("userId", "clientId") DO UPDATE SET "scopes" = excluded."scopes", "createdAt" = excluded."createdAt";
END;

CREATE TRIGGER "passkey_session_guard" BEFORE INSERT ON "session"
WHEN NEW."passkeyId" IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM "passkey" p JOIN "user" u ON u."id" = p."userId" WHERE p."id" = NEW."passkeyId" AND p."userId" = NEW."userId"
        AND u."emailVerified" = 1 AND coalesce(u."banned", 0) = 0 AND u."deletionRequestedAt" IS NULL
)
BEGIN SELECT RAISE(ABORT, 'PASSKEY_NOT_AVAILABLE'); END;

CREATE TRIGGER "passkey_counter_guard" BEFORE UPDATE OF "counter" ON "passkey"
WHEN (NEW."counter" <> 0 OR OLD."counter" <> 0) AND NEW."counter" <= OLD."counter"
BEGIN SELECT RAISE(ABORT, 'PASSKEY_COUNTER_REPLAY'); END;

CREATE TRIGGER "passkey_registration_guard" BEFORE INSERT ON "passkey"
BEGIN
    SELECT CASE WHEN NOT EXISTS (
        SELECT 1 FROM "verification" v JOIN "user" u ON u."id" = NEW."userId"
        JOIN "session" s ON s."id" = json_extract(v."value", '$.sessionId') AND s."userId" = u."id"
        WHERE v."identifier" = 'passkey:register:' || NEW."credentialID" AND v."expiresAt" > strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
        AND json_extract(v."value", '$.userId') = u."id" AND u."emailVerified" = 1 AND coalesce(u."banned", 0) = 0 AND u."deletionRequestedAt" IS NULL
        AND s."expiresAt" > strftime('%Y-%m-%dT%H:%M:%fZ', 'now') AND s."oauthRevokedAt" IS NULL
        AND (EXISTS (SELECT 1 FROM "account" a WHERE a."userId" = u."id" AND a."providerId" = 'credential' AND a."password" = json_extract(v."value", '$.authorization.credentialHash'))
            OR EXISTS (SELECT 1 FROM "securityProof" p WHERE p."id" = json_extract(v."value", '$.authorization.proofId') AND p."userId" = u."id" AND p."sessionId" = s."id"
                AND p."purpose" = 'passkeys/add' AND p."used" = 1 AND p."expiresAt" > unixepoch('subsec') * 1000))
        AND (SELECT count(*) FROM "passkey" WHERE "userId" = u."id") < 20
    ) THEN RAISE(ABORT, 'PASSKEY_NOT_AVAILABLE') END;
END;

CREATE TRIGGER "passkey_registration_consume" AFTER INSERT ON "passkey"
BEGIN DELETE FROM "verification" WHERE "identifier" = 'passkey:register:' || NEW."credentialID"; END;

CREATE TRIGGER "passkey_frozen_update" BEFORE UPDATE ON "passkey"
WHEN EXISTS (SELECT 1 FROM "user" WHERE "id" = OLD."userId" AND (coalesce("banned", 0) = 1 OR "emailVerified" = 0 OR "deletionRequestedAt" IS NOT NULL))
BEGIN SELECT RAISE(ABORT, 'PASSKEY_NOT_AVAILABLE'); END;

CREATE TRIGGER "passkey_last_login_method" BEFORE DELETE ON "passkey"
WHEN EXISTS (SELECT 1 FROM "user" WHERE "id" = OLD."userId" AND "deletionRequestedAt" IS NULL)
    AND NOT EXISTS (SELECT 1 FROM "passkey" WHERE "userId" = OLD."userId" AND "id" <> OLD."id")
    AND NOT EXISTS (SELECT 1 FROM "account" a LEFT JOIN "socialConnection" c ON c."id" = a."providerId" WHERE a."userId" = OLD."userId"
        AND ((a."providerId" = 'credential' AND a."password" IS NOT NULL) OR (c."enabled" = 1 AND c."archived" = 0)))
BEGIN SELECT RAISE(ABORT, 'PASSKEY_LAST_LOGIN_METHOD'); END;

CREATE TRIGGER "webhookSubscription_limit_insert" BEFORE INSERT ON "webhookSubscription"
WHEN (SELECT count(*) FROM "webhookSubscription") >= 100 OR (NEW."enabled" = 1 AND (SELECT count(*) FROM "webhookSubscription" WHERE "enabled" = 1) >= 20)
BEGIN SELECT RAISE(ABORT, 'WEBHOOK_LIMIT_REACHED'); END;

CREATE TRIGGER "webhookSubscription_limit_update" BEFORE UPDATE OF "enabled" ON "webhookSubscription"
WHEN NEW."enabled" = 1 AND OLD."enabled" = 0 AND (SELECT count(*) FROM "webhookSubscription" WHERE "enabled" = 1) >= 20
BEGIN SELECT RAISE(ABORT, 'WEBHOOK_LIMIT_REACHED'); END;

CREATE TRIGGER "businessEvent_immutable" BEFORE UPDATE ON "businessEvent"
BEGIN SELECT RAISE(ABORT, 'BUSINESS_EVENT_IMMUTABLE'); END;

CREATE TRIGGER "businessEvent_fanout" AFTER INSERT ON "businessEvent"
BEGIN
    INSERT INTO "webhookDelivery" ("id","eventId","subscriptionId","generation","nextAttemptAt","createdAt")
    SELECT lower(hex(randomblob(16))), NEW."id", s."id", s."generation", unixepoch('subsec') * 1000, NEW."createdAt"
    FROM "webhookSubscription" s WHERE s."enabled" = 1 AND EXISTS (SELECT 1 FROM json_each(s."events") WHERE value = NEW."type");
END;

CREATE TRIGGER "business_user_created" AFTER INSERT ON "user"
BEGIN
    INSERT INTO "businessEvent" ("id","type","subjectId","data","createdAt","expiresAt") SELECT lower(hex(randomblob(16))), 'user.created', NEW."id", json_object('emailVerified', json(CASE WHEN NEW."emailVerified" = 1 THEN 'true' ELSE 'false' END)), strftime('%Y-%m-%dT%H:%M:%fZ','now'), unixepoch('subsec') * 1000 + 604800000 ;
    INSERT INTO "businessEvent" ("id","type","subjectId","data","createdAt","expiresAt") SELECT lower(hex(randomblob(16))), 'email.verified', NEW."id", json_object('primary', json('true')), strftime('%Y-%m-%dT%H:%M:%fZ','now'), unixepoch('subsec') * 1000 + 604800000 WHERE NEW."emailVerified" = 1;
END;

CREATE TRIGGER "business_email_verified" AFTER UPDATE OF "verified" ON "userEmail"
WHEN OLD."verified" = 0 AND NEW."verified" = 1
BEGIN INSERT INTO "businessEvent" ("id","type","subjectId","data","createdAt","expiresAt") SELECT lower(hex(randomblob(16))), 'email.verified', NEW."userId", json_object('primary', json(CASE WHEN EXISTS (SELECT 1 FROM "user" WHERE "id" = NEW."userId" AND "email" = NEW."email" COLLATE NOCASE) THEN 'true' ELSE 'false' END)), strftime('%Y-%m-%dT%H:%M:%fZ','now'), unixepoch('subsec') * 1000 + 604800000 ;
END;

CREATE TRIGGER "business_user_updated" AFTER UPDATE OF "name","username","email","image","locale" ON "user"
WHEN NEW."deletionRequestedAt" IS NULL AND (OLD."name" IS NOT NEW."name" OR OLD."username" IS NOT NEW."username" OR OLD."email" IS NOT NEW."email" OR OLD."image" IS NOT NEW."image" OR OLD."locale" IS NOT NEW."locale")
BEGIN INSERT INTO "businessEvent" ("id","type","subjectId","data","createdAt","expiresAt") SELECT lower(hex(randomblob(16))), 'user.updated', NEW."id", json_object('fields', json((SELECT json_group_array(field) FROM (SELECT 'name' AS field WHERE OLD."name" IS NOT NEW."name" UNION ALL SELECT 'username' WHERE OLD."username" IS NOT NEW."username" UNION ALL SELECT 'email' WHERE OLD."email" IS NOT NEW."email" UNION ALL SELECT 'image' WHERE OLD."image" IS NOT NEW."image" UNION ALL SELECT 'locale' WHERE OLD."locale" IS NOT NEW."locale")))), strftime('%Y-%m-%dT%H:%M:%fZ','now'), unixepoch('subsec') * 1000 + 604800000 ;
END;

CREATE TRIGGER "business_user_suspension" AFTER UPDATE OF "banned" ON "user"
WHEN NEW."deletionRequestedAt" IS NULL AND coalesce(OLD."banned",0) <> coalesce(NEW."banned",0)
BEGIN
    INSERT INTO "businessEvent" ("id","type","subjectId","data","createdAt","expiresAt") SELECT lower(hex(randomblob(16))), 'user.suspended', NEW."id", json('{}'), strftime('%Y-%m-%dT%H:%M:%fZ','now'), unixepoch('subsec') * 1000 + 604800000 WHERE NEW."banned" = 1;
    INSERT INTO "businessEvent" ("id","type","subjectId","data","createdAt","expiresAt") SELECT lower(hex(randomblob(16))), 'user.restored', NEW."id", json('{}'), strftime('%Y-%m-%dT%H:%M:%fZ','now'), unixepoch('subsec') * 1000 + 604800000 WHERE coalesce(NEW."banned",0) = 0;
END;

CREATE TRIGGER "business_user_deleted" AFTER DELETE ON "user"
BEGIN INSERT INTO "businessEvent" ("id","type","subjectId","data","createdAt","expiresAt") SELECT lower(hex(randomblob(16))), 'user.deleted', OLD."id", json('{}'), strftime('%Y-%m-%dT%H:%M:%fZ','now'), unixepoch('subsec') * 1000 + 604800000 ;
END;
