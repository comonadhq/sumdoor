---- MODULE CategoryDoors ----
EXTENDS Integers

Writers == {"service", "platform", "job"}
Rows == {"global", "jobGlobal", "space"}
MaxCommits == 4

Writes == [by : Writers, row : Rows]

GateAdmits(w) ==
  \/ w.row = "space"
  \/ w.by = "platform"
  \/ w.by = "job" /\ w.row = "jobGlobal"

VARIABLES
  stored,
  used,
  token,
  tokenWhileUsed,
  removedWithoutToken,
  commits,
  pending,
  audits,
  admitted

vars == <<stored, used, token, tokenWhileUsed, removedWithoutToken, commits, pending, audits, admitted>>

Init ==
  /\ stored = TRUE
  /\ used = FALSE
  /\ token = FALSE
  /\ tokenWhileUsed = FALSE
  /\ removedWithoutToken = FALSE
  /\ commits = 0
  /\ pending = 0
  /\ audits = 0
  /\ admitted = {}

PutToUse ==
  /\ stored
  /\ ~used
  /\ used' = TRUE
  /\ UNCHANGED <<stored, token, tokenWhileUsed, removedWithoutToken, commits, pending, audits, admitted>>

FreeFromUse ==
  /\ used
  /\ used' = FALSE
  /\ UNCHANGED <<stored, token, tokenWhileUsed, removedWithoutToken, commits, pending, audits, admitted>>

AskForToken ==
  /\ stored
  /\ ~token
  /\ ~used
  /\ token' = TRUE
  /\ tokenWhileUsed' = (tokenWhileUsed \/ used)
  /\ UNCHANGED <<stored, used, removedWithoutToken, commits, pending, audits, admitted>>

DeleteWithToken ==
  /\ stored
  /\ token
  /\ ~used
  /\ commits < MaxCommits
  /\ stored' = FALSE
  /\ token' = FALSE
  /\ removedWithoutToken' = (removedWithoutToken \/ ~token)
  /\ commits' = commits + 1
  /\ pending' = pending + 1
  /\ UNCHANGED <<used, tokenWhileUsed, audits, admitted>>

Restore ==
  /\ ~stored
  /\ commits < MaxCommits
  /\ stored' = TRUE
  /\ commits' = commits + 1
  /\ pending' = pending + 1
  /\ UNCHANGED <<used, token, tokenWhileUsed, removedWithoutToken, audits, admitted>>

EmitActivity ==
  /\ pending > 0
  /\ pending' = pending - 1
  /\ audits' = audits + 1
  /\ UNCHANGED <<stored, used, token, tokenWhileUsed, removedWithoutToken, commits, admitted>>

AdmitWrite(w) ==
  /\ GateAdmits(w)
  /\ w \notin admitted
  /\ admitted' = admitted \cup {w}
  /\ UNCHANGED <<stored, used, token, tokenWhileUsed, removedWithoutToken, commits, pending, audits>>

Next ==
  \/ PutToUse
  \/ FreeFromUse
  \/ AskForToken
  \/ DeleteWithToken
  \/ Restore
  \/ EmitActivity
  \/ \E w \in Writes : AdmitWrite(w)

Spec == Init /\ [][Next]_vars

TypeOK ==
  /\ stored \in BOOLEAN
  /\ used \in BOOLEAN
  /\ token \in BOOLEAN
  /\ tokenWhileUsed \in BOOLEAN
  /\ removedWithoutToken \in BOOLEAN
  /\ commits \in 0..MaxCommits
  /\ pending \in 0..MaxCommits
  /\ audits \in 0..MaxCommits
  /\ admitted \subseteq Writes

UsedCategoryStays ==
  used => stored

NoTokenForRefusedDelete ==
  ~tokenWhileUsed

DeleteNeedsToken ==
  ~removedWithoutToken

EachCommitIsAudited ==
  audits + pending = commits

GlobalsKeepTheirWriters ==
  /\ \A w \in admitted : w.row = "global" => w.by = "platform"
  /\ \A w \in admitted : w.row = "jobGlobal" => w.by # "service"

====
