---- MODULE StackTestPorts ----
EXTENDS Naturals

CONSTANTS SupabaseBase, AppBase

VARIABLES caller, ports, listener, checked, observed

vars == <<caller, ports, listener, checked, observed>>

Callers == {"new", "force", "down"}
SupabaseBlock(base) == base..(base + 9)
AppBlock(base) == base..(base + 3)

ReservedSupabase ==
  {54820, 56720, 56820, 56920, 57020,
   54320, 54330, 54420, 54520, 54620, 54720,
   56020, 56120, 56220, 56320, 56420, 56520, 56620}
ReservedApps == {3500, 3510, 3520, 3530, 3540}
ReservedPorts ==
  (UNION {SupabaseBlock(b) : b \in ReservedSupabase}) \cup
  (UNION {AppBlock(b) : b \in ReservedApps})

Result(busy) ==
  IF busy = 0
  THEN [exitCode |-> 0, stdout |-> "port map", stderr |-> ""]
  ELSE [exitCode |-> 2, stdout |-> "", stderr |-> <<"ports already listening", busy>>]

TypeOK ==
  /\ caller \in Callers
  /\ ports \subseteq 1..65535
  /\ listener \in ports \cup {0}
  /\ checked \in BOOLEAN
  /\ DOMAIN observed \subseteq {"exitCode", "stdout", "stderr"}

Init ==
  /\ caller \in Callers
  /\ ports = {}
  /\ listener = 0
  /\ checked = FALSE
  /\ observed = Result(0)

Render ==
  /\ ports = {}
  /\ ports' = SupabaseBlock(SupabaseBase) \cup AppBlock(AppBase)
  /\ listener' \in ports' \cup {0}
  /\ UNCHANGED <<caller, checked, observed>>

CheckRender ==
  /\ ports # {}
  /\ observed' = Result(listener)
  /\ checked' = TRUE
  /\ UNCHANGED <<caller, ports, listener>>

Next == Render \/ CheckRender
Spec == Init /\ [][Next]_vars

BelowEphemeralRange == \A port \in ports : port < 32768
OutsideReservedBlocks ==
  /\ ports \cap ReservedPorts = {}
  /\ SupabaseBlock(SupabaseBase) \cap AppBlock(AppBase) = {}
FailureSurfacesDiagnostics ==
  checked /\ listener # 0 =>
    /\ DOMAIN observed = {"exitCode", "stdout", "stderr"}
    /\ observed.exitCode = 2
    /\ observed.stdout = ""
    /\ observed.stderr = <<"ports already listening", listener>>
====
