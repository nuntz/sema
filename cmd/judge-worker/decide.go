package main

import (
	"cmp"
	"slices"

	"github.com/nuntz/sema/internal/judge"
)

// decision is what one Rule would decide for an Item.
type decision struct {
	// Chosen is the Cluster the Item would join, null when the Rule accepts none.
	Chosen *string `json:"chosen"`
	// AlsoAccepted are the other Clusters the Rule accepts.
	AlsoAccepted []string `json:"also_accepted"`
}

// decide adds what the answers about each Nearby Cluster come to and, unless a
// question went unanswered, what each Rule would decide from them.
func (r *record) decide() {
	for index := range r.NearbyClusters {
		r.check(&r.NearbyClusters[index])
	}
	if r.Incomplete {
		return
	}
	r.Decisions = map[string]decision{}
	for name, rule := range judge.Rules {
		r.Decisions[name] = decide(rule, r.NearbyClusters)
	}
}

// check adds the checks and the grade of cluster, leaving out what rests on a
// question that wasn't answered, or wasn't asked because cluster was skipped.
func (r *record) check(cluster *nearbyCluster) {
	item, answered := r.readAs(judge.News, r.ItemID)
	shown := []string{}
	for _, id := range cluster.ShownIDs {
		member, ok := r.readAs(judge.News, id)
		shown, answered = append(shown, member), answered && ok
	}
	if answered {
		cluster.NewsOK = new(judge.NewsCheck(item, shown))
	}
	if group, ok := r.readAs(judge.OneEvent, cluster.ClusterID); ok {
		cluster.OneEventOK = new(judge.OneEventCheck(group))
	}
	cluster.Grade, _ = r.readAs(judge.Grade, cluster.ClusterID)
}

// readAs returns the word that the answer to the question of kind about id
// comes down to, and whether there was an answer.
func (r *record) readAs(kind judge.Kind, id string) (word string, answered bool) {
	for _, question := range r.Questions {
		if question.Kind == kind && (slices.Contains(question.ItemIDs, id) || slices.Contains(question.ClusterIDs, id)) {
			return question.ReadAs, question.Answer != nil
		}
	}
	return "", false
}

// decide returns what rule would decide among clusters.
func decide(rule judge.Rule, clusters []nearbyCluster) decision {
	accepted := slices.DeleteFunc(slices.Clone(clusters), func(cluster nearbyCluster) bool {
		return !passes(cluster.NewsOK) || !passes(cluster.OneEventOK) || !rule(cluster.Grade, cluster.gap)
	})
	decided := decision{AlsoAccepted: []string{}}
	if len(accepted) == 0 {
		return decided
	}
	// On an exact tie the replay chooses the highest ID, though it lists the
	// lowest first.
	chosen := slices.MaxFunc(accepted, func(a, b nearbyCluster) int {
		return cmp.Or(cmp.Compare(a.Score, b.Score), cmp.Compare(a.ClusterID, b.ClusterID))
	}).ClusterID
	decided.Chosen = &chosen
	for _, cluster := range accepted {
		if cluster.ClusterID != chosen {
			decided.AlsoAccepted = append(decided.AlsoAccepted, cluster.ClusterID)
		}
	}
	return decided
}

func passes(check *bool) bool { return check != nil && *check }
