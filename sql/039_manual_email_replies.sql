-- A direct reply can be linked to a lead even when no campaign matches.
-- Keep the foreign key for all replies that do have a campaign.
IF EXISTS (SELECT 1 FROM sys.columns
 WHERE object_id=OBJECT_ID('dbo.CrmEmailReplies') AND name='CampaignId' AND is_nullable=0)
 ALTER TABLE dbo.CrmEmailReplies ALTER COLUMN CampaignId int NULL;
GO
