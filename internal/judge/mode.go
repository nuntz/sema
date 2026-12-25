package judge

// ModeLog is the only mode that turns the Judge on for a user. A missing,
// unreadable or unknown mode means off (ADR 0011).
const ModeLog = "log"

// Version is logged with every record. Raise it with any change to what is
// asked, what is decided, or which Clusters are found, so that records made
// under different rules are never compared as one.
const Version = "2"
