-- Existing sandbox revisions were gateway-only. Never upgrade them implicitly.
ALTER TABLE environments ADD COLUMN review TEXT CHECK(review IS NULL OR json_valid(review));
ALTER TABLE threads ADD COLUMN checkout_sha TEXT;
ALTER TABLE turns ADD COLUMN workspace TEXT CHECK(workspace IS NULL OR json_valid(workspace));

-- A non-pairable identity lets the existing lease, budget, concurrency and audit
-- triggers govern cloud turns too. One concurrent review for this owner.
INSERT INTO controllers(id,label,created,public_key,revoked,platform)
VALUES('cloud-review','Cloudflare',unixepoch()*1000,'internal:cloud-review',0,'linux');
