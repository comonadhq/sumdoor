---------------------------- MODULE JobsDispatch ----------------------------
EXTENDS Naturals

Envs == {"dev", "prod"}
TxModes == {"ambient", "explicit"}
CronFlags == {"true", "TRUE", "1", "false", "unset"}

VARIABLES
  env,
  hasKey,
  routed,
  txMode,
  txOpen,
  committed,
  dispatchedBeforeCommit,
  inlineRanProdRouted,
  callApiInExplicitTx,
  cronFlag,
  cronRan,
  dbLimit

vars == <<
  env,
  hasKey,
  routed,
  txMode,
  txOpen,
  committed,
  dispatchedBeforeCommit,
  inlineRanProdRouted,
  callApiInExplicitTx,
  cronFlag,
  cronRan,
  dbLimit
>>

TypeOK ==
  /\ env \in Envs
  /\ hasKey \in BOOLEAN
  /\ routed \in BOOLEAN
  /\ txMode \in TxModes
  /\ txOpen \in BOOLEAN
  /\ committed \in BOOLEAN
  /\ dispatchedBeforeCommit \in BOOLEAN
  /\ inlineRanProdRouted \in BOOLEAN
  /\ callApiInExplicitTx \in BOOLEAN
  /\ cronFlag \in CronFlags
  /\ cronRan \in BOOLEAN
  /\ dbLimit \in 1..10

Init ==
  /\ env = "dev"
  /\ hasKey = FALSE
  /\ routed = TRUE
  /\ txMode = "ambient"
  /\ txOpen = FALSE
  /\ committed = FALSE
  /\ dispatchedBeforeCommit = FALSE
  /\ inlineRanProdRouted = FALSE
  /\ callApiInExplicitTx = FALSE
  /\ cronFlag = "unset"
  /\ cronRan = FALSE
  /\ dbLimit = 10

Configure(e, k, r, m) ==
  /\ e \in Envs
  /\ k \in BOOLEAN
  /\ r \in BOOLEAN
  /\ m \in TxModes
  /\ ~txOpen
  /\ env' = e
  /\ hasKey' = k
  /\ routed' = r
  /\ txMode' = m
  /\ committed' = FALSE
  /\ UNCHANGED <<txOpen, dispatchedBeforeCommit, inlineRanProdRouted, callApiInExplicitTx, cronFlag, cronRan, dbLimit>>

CommitWindow ==
  /\ ~committed
  /\ committed' = TRUE
  /\ UNCHANGED <<env, hasKey, routed, txMode, txOpen, dispatchedBeforeCommit, inlineRanProdRouted, callApiInExplicitTx, cronFlag, cronRan, dbLimit>>

DispatchInline ==
  /\ committed
  /\ ~(env = "prod" /\ routed /\ ~hasKey)
  /\ inlineRanProdRouted' = (env = "prod" /\ routed /\ ~hasKey)
  /\ dispatchedBeforeCommit' = ~committed
  /\ UNCHANGED <<env, hasKey, routed, txMode, txOpen, committed, callApiInExplicitTx, cronFlag, cronRan, dbLimit>>

DispatchTrigger ==
  /\ committed
  /\ routed
  /\ hasKey
  /\ dispatchedBeforeCommit' = ~committed
  /\ UNCHANGED <<env, hasKey, routed, txMode, txOpen, committed, inlineRanProdRouted, callApiInExplicitTx, cronFlag, cronRan, dbLimit>>

EnterExplicitTx ==
  /\ txMode = "explicit"
  /\ ~txOpen
  /\ txOpen' = TRUE
  /\ UNCHANGED <<env, hasKey, routed, txMode, committed, dispatchedBeforeCommit, inlineRanProdRouted, callApiInExplicitTx, cronFlag, cronRan, dbLimit>>

ExitExplicitTx ==
  /\ txMode = "explicit"
  /\ txOpen
  /\ txOpen' = FALSE
  /\ UNCHANGED <<env, hasKey, routed, txMode, committed, dispatchedBeforeCommit, inlineRanProdRouted, callApiInExplicitTx, cronFlag, cronRan, dbLimit>>

CallApi ==
  /\ ~(txMode = "explicit" /\ txOpen)
  /\ callApiInExplicitTx' = (txMode = "explicit" /\ txOpen)
  /\ UNCHANGED <<env, hasKey, routed, txMode, txOpen, committed, dispatchedBeforeCommit, inlineRanProdRouted, cronFlag, cronRan, dbLimit>>

RunCron(flag) ==
  /\ flag \in CronFlags
  /\ cronFlag' = flag
  /\ cronRan' = (flag = "true")
  /\ UNCHANGED <<env, hasKey, routed, txMode, txOpen, committed, dispatchedBeforeCommit, inlineRanProdRouted, callApiInExplicitTx, dbLimit>>

AttachDbLimit(limit) ==
  /\ limit \in 1..10
  /\ dbLimit' = limit
  /\ UNCHANGED <<env, hasKey, routed, txMode, txOpen, committed, dispatchedBeforeCommit, inlineRanProdRouted, callApiInExplicitTx, cronFlag, cronRan>>

Next ==
  \/ \E e \in Envs, k \in BOOLEAN, r \in BOOLEAN, m \in TxModes : Configure(e, k, r, m)
  \/ CommitWindow
  \/ DispatchInline
  \/ DispatchTrigger
  \/ EnterExplicitTx
  \/ ExitExplicitTx
  \/ CallApi
  \/ \E flag \in CronFlags : RunCron(flag)
  \/ \E limit \in 1..10 : AttachDbLimit(limit)

Spec == Init /\ [][Next]_vars

NoInlineRoutedInProdWithoutKey ==
  ~inlineRanProdRouted

NoCallApiInsideExplicitTx ==
  ~callApiInExplicitTx

NoDispatchBeforeCommit ==
  ~dispatchedBeforeCommit

CronRunsOnlyWhenExactTrue ==
  cronRan => cronFlag = "true"

DbLimitBounded ==
  dbLimit <= 10

=============================================================================
