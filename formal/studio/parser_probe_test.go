package config

import (
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
)

func TestStudioModelObservations(t *testing.T) {
	var observations []string
	for _, present := range []bool{false, true} {
		for _, mode := range []string{"empty", "reference", "absent"} {
			t.Run(fmt.Sprintf("%s/%t", mode, present), func(t *testing.T) {
				t.Setenv("OPENAI_API_KEY", "")
				if present {
					t.Setenv("OPENAI_API_KEY", "studio-model-sentinel")
				} else if err := os.Unsetenv("OPENAI_API_KEY"); err != nil {
					t.Fatal(err)
				}
				text := "[studio]\nenabled = true\n"
				if mode == "empty" {
					text += "openai_api_key = \"\"\n"
				} else if mode == "reference" {
					text += "openai_api_key = \"env(OPENAI_API_KEY)\"\n"
				}
				dir := t.TempDir()
				if err := os.WriteFile(filepath.Join(dir, "config.toml"), []byte(text), 0600); err != nil {
					t.Fatal(err)
				}
				config := NewConfig()
				if err := config.loadFromFile("config.toml", os.DirFS(dir)); err != nil {
					t.Fatal(err)
				}
				if !config.Studio.Enabled {
					t.Fatal("Studio was disabled")
				}
				raw := config.Studio.OpenaiApiKey.Value
				var resolved string
				switch raw {
				case "":
				case "studio-model-sentinel":
					resolved = "sentinel"
				case "env(OPENAI_API_KEY)":
					resolved = "unresolvedReference"
				default:
					t.Fatalf("Unexpected synthetic parser result: %q", raw)
				}
				fmt.Printf("STUDIO_PARSER_CASE %s/%t = %q\n", mode, present, raw)
				observations = append(observations, fmt.Sprintf("mode = %q /\\ environmentPresent = %s -> %q", mode, strings.ToUpper(fmt.Sprint(present)), resolved))
			})
		}
	}
	if len(observations) != 6 {
		t.Fatal("The parser did not complete all six observations")
	}
	model, err := os.ReadFile(os.Getenv("SUMDOOR_STUDIO_MODEL"))
	if err != nil {
		t.Fatal(err)
	}
	dir := t.TempDir()
	files := map[string]string{
		"Studio.tla":               string(model),
		"ParserCorrespondence.tla": "---- MODULE ParserCorrespondence ----\nEXTENDS Studio\nObserved == CASE " + strings.Join(observations, "\n [] ") + "\nParserMatches == Resolved = Observed\n====\n",
		"ParserCorrespondence.cfg": "SPECIFICATION Spec\nINVARIANTS TypeOK ParserMatches\n",
	}
	for name, content := range files {
		if err := os.WriteFile(filepath.Join(dir, name), []byte(content), 0600); err != nil {
			t.Fatal(err)
		}
	}
	checker := exec.Command("java", "-Xmx512m", "-cp", os.Getenv("ASTACK_TLC_JAR"), "tlc2.TLC", "-workers", "1", "-seed", "1", "-config", "ParserCorrespondence.cfg", "ParserCorrespondence")
	checker.Dir = dir
	output, err := checker.CombinedOutput()
	fmt.Print(string(output))
	if err != nil || !strings.Contains(string(output), "Model checking completed. No error has been found.") {
		t.Fatalf("Resolved differs from actual parser observations: %v", err)
	}
}
