-- Independent of the acquisition outreach queue. No implicit subscriptions.
SET XACT_ABORT ON;
GO
IF OBJECT_ID(N'dbo.MarketingEmailTemplates',N'U') IS NULL
CREATE TABLE dbo.MarketingEmailTemplates (
  TemplateId int IDENTITY PRIMARY KEY,
  ContentJson nvarchar(max) NOT NULL CHECK (ISJSON(ContentJson)=1),
  UpdatedAt datetime2 NOT NULL DEFAULT SYSUTCDATETIME()
);
IF OBJECT_ID(N'dbo.MarketingEmailCampaigns',N'U') IS NULL
CREATE TABLE dbo.MarketingEmailCampaigns (
  CampaignId int IDENTITY PRIMARY KEY,
  ClientId uniqueidentifier NOT NULL UNIQUE,
  ContentJson nvarchar(max) NOT NULL CHECK (ISJSON(ContentJson)=1),
  State varchar(20) NOT NULL CHECK (State IN ('Draft','Scheduled','Sending','Completed','Cancelled')),
  SendAt datetime2 NULL,
  UpdatedAt datetime2 NOT NULL DEFAULT SYSUTCDATETIME()
);
IF OBJECT_ID(N'dbo.MarketingEmailPreferences',N'U') IS NULL
CREATE TABLE dbo.MarketingEmailPreferences (
  Email nvarchar(320) NOT NULL PRIMARY KEY,
  Subscribed bit NOT NULL,
  Evidence nvarchar(255) NOT NULL,
  UpdatedAt datetime2 NOT NULL DEFAULT SYSUTCDATETIME()
);
IF OBJECT_ID(N'dbo.MarketingEmailRecipients',N'U') IS NULL
BEGIN
  CREATE TABLE dbo.MarketingEmailRecipients (
    RecipientId bigint IDENTITY PRIMARY KEY,
    CampaignId int NOT NULL REFERENCES dbo.MarketingEmailCampaigns(CampaignId),
    Email nvarchar(320) NOT NULL, FirstName nvarchar(255) NOT NULL,
    Token uniqueidentifier NOT NULL DEFAULT NEWID() UNIQUE,
    State varchar(20) NOT NULL DEFAULT 'Queued',
    ProviderId nvarchar(255) NULL,
    Attempts int NOT NULL DEFAULT 0, NextAttempt datetime2 NULL, FirstAttempt datetime2 NULL,
    DeliveredAt datetime2 NULL, OpenedAt datetime2 NULL, ClickedAt datetime2 NULL,
    Failure nvarchar(200) NULL,
    UNIQUE(CampaignId,Email)
  );
  CREATE INDEX IX_MarketingEmailQueue ON dbo.MarketingEmailRecipients(State,NextAttempt,CampaignId);
  CREATE UNIQUE INDEX UX_MarketingProvider ON dbo.MarketingEmailRecipients(ProviderId) WHERE ProviderId IS NOT NULL;
END;
GO
CREATE OR ALTER VIEW dbo.MarketingEmailAudience AS
WITH contacts AS (
  SELECT l.LeadId, LOWER(LTRIM(RTRIM(l.Email))) Email, l.Name, l.FirstName, l.Status, COALESCE(NULLIF(l.Source,''),'Manual') Source,
    CASE WHEN UPPER(l.ConsentStatus) IN ('DENIED','REVOKED','OPTED_OUT','UNSUBSCRIBED','DO_NOT_CONTACT') THEN 1 ELSE 0 END Blocked,
    CASE WHEN UPPER(l.ConsentStatus) IN ('GRANTED','OPT_IN') THEN 1 ELSE 0 END Granted
  FROM dbo.Leads l WHERE l.Email LIKE '%_@_%._%' AND l.Email NOT LIKE '% %' AND l.Email NOT LIKE '%@%@%'
), ranked AS (
  SELECT *,MAX(Blocked) OVER(PARTITION BY Email) Denied,MAX(Granted) OVER(PARTITION BY Email) OptedIn,
    ROW_NUMBER() OVER(PARTITION BY Email ORDER BY LeadId DESC) AS rn FROM contacts
)
SELECT l.LeadId, l.Email, l.Name, l.FirstName, l.Status, l.Source,
  CASE WHEN l.Denied=1 OR EXISTS (
    SELECT 1 FROM dbo.AIAcquisitionProspectContacts c
    JOIN dbo.AIAcquisitionProspects p ON p.AIAcquisitionProspectId=c.AIAcquisitionProspectId
    WHERE c.ContactType='EMAIL' AND LOWER(LTRIM(RTRIM(c.ContactValue)))=l.Email
      AND (c.SuppressedAt IS NOT NULL OR p.OptedOut=1 OR p.ConsentStatus IN ('DENIED','REVOKED','OPTED_OUT'))
  ) THEN 'Suppressed'
  WHEN pref.Subscribed=0 THEN 'Unsubscribed'
  WHEN pref.Subscribed=1 OR l.OptedIn=1 THEN 'Subscribed'
  ELSE 'No consent' END AS Permission
FROM ranked l LEFT JOIN dbo.MarketingEmailPreferences pref ON pref.Email=l.Email
WHERE l.rn=1;
GO
