/** English names of `playoff_matchup.round`, for the admin area. */
export const playoffRoundLabels: Record<string, string> = {
  "round-of-16": "Round of 16",
  "play-in": "Play-in",
  "quarter-final": "Quarterfinals",
  semifinal: "Semifinals",
  "third-place": "Third Place",
  final: "Final",
};

/** Brackets store the Spanish label the public pages show. */
export function getEnglishMatchupLabel(label: string) {
  return label === "Tercer Lugar" ? playoffRoundLabels["third-place"] : label;
}
