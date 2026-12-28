-- People read these texts, so they never name another permission by its key. Seeding never updates
-- an existing permission row, so change the stored text here. Forward-only and idempotent.
UPDATE "permissions"
SET "description" = 'Edit an office membership. Changing the role also needs the permission to assign roles.'
WHERE "key" = 'office.member.update';
