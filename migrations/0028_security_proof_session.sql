-- Session expiry checks this cascading foreign key for every deleted session.
CREATE INDEX "securityProof_sessionId_idx" ON "securityProof" ("sessionId");
