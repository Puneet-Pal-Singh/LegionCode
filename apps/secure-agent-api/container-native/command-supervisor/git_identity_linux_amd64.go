//go:build linux && amd64

package main

import (
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"strings"
	"syscall"
)

type protectedGitIdentityRequest struct {
	Binding        binding            `json:"binding"`
	Root           string             `json:"root"`
	ExpectedRoot   rootIdentity       `json:"expectedRoot"`
	ExpectedBootID string             `json:"expectedBootId"`
	Metadata       metadataProtection `json:"metadata"`
	WorkingBranch  string             `json:"workingBranch"`
	ObjectIDLength int                `json:"objectIdLength"`
}

func observeProtectedGitIdentity() error {
	var output bytes.Buffer
	if err := observeProtectedGitIdentityOwned(&output); err != nil {
		return err
	}
	_, err := os.Stdout.Write(output.Bytes())
	return err
}

// Only the exact task checkout's ordinary, loose branch ref is supported.
// The receipt is an observation. Any future writer must still compare-and-swap.
func observeProtectedGitIdentityOwned(output io.Writer) (failure error) {
	var input protectedGitIdentityRequest
	if requireToolIdentity() != nil ||
		decodeBounded(os.Stdin, maxRequestBytes, &input) != nil ||
		validateProductBinding(input.Binding) != nil {
		return errors.New("git_identity_input_unavailable")
	}
	name := filepath.Base(input.Root)
	paths := input.Metadata.Paths
	if !opaqueID.MatchString(name) || name == "." || name == ".." ||
		input.Root != "/home/sandbox/checkouts/"+name ||
		input.WorkingBranch != "task/"+name ||
		(input.ObjectIDLength != 40 && input.ObjectIDLength != 64) ||
		paths.WorkspaceRoot != input.Root || paths.GitEntry != input.Root+"/.git" ||
		paths.GitDirectory != paths.GitEntry || paths.CommonDirectory != paths.GitEntry ||
		paths.BacklinkPath != nil || paths.BacklinkRecordPath != nil ||
		len(input.Metadata.Entries) != 1 || input.Metadata.Entries[0].Path != paths.GitEntry {
		return errors.New("git_identity_scope_unavailable")
	}
	boot, err := os.ReadFile("/proc/sys/kernel/random/boot_id")
	if err != nil || strings.TrimSpace(string(boot)) != input.ExpectedBootID {
		return errors.New("sandbox_generation_changed")
	}
	root, err := openHeldWorkspace(input.Root, input.ExpectedRoot)
	if err != nil {
		return err
	}
	defer func() {
		if root.Close() != nil {
			failure = errors.New("workspace_close_unconfirmed")
		}
	}()
	metadata, err := pinMetadata(input.Metadata, root)
	if err != nil {
		return err
	}
	defer func() {
		for _, file := range metadata {
			if file.Close() != nil {
				failure = errors.New("metadata_close_unconfirmed")
			}
		}
	}()
	device := input.Metadata.Entries[0].Device
	head, err := readProtectedGitRecord(metadata[0], device, "HEAD")
	if err != nil || head != "ref: refs/heads/"+input.WorkingBranch+"\n" {
		return errors.New("git_head_changed")
	}
	loose, err := readProtectedGitRecord(metadata[0], device, "refs", "heads", "task", name)
	if err != nil || len(loose) != input.ObjectIDLength+1 || !strings.HasSuffix(loose, "\n") {
		return errors.New("git_branch_tip_unavailable")
	}
	tip := strings.TrimSuffix(loose, "\n")
	if strings.IndexFunc(tip, func(r rune) bool { return !(r >= '0' && r <= '9' || r >= 'a' && r <= 'f') }) >= 0 ||
		tip == strings.Repeat("0", input.ObjectIDLength) {
		return errors.New("git_branch_tip_unavailable")
	}
	current, err := openHeldWorkspace(input.Root, input.ExpectedRoot)
	if err != nil {
		return err
	}
	graphErr := verifyMetadataGraph(input.Metadata, metadata, current)
	if closeErr := current.Close(); graphErr != nil || closeErr != nil {
		return errors.New("metadata_association_unavailable")
	}
	return json.NewEncoder(output).Encode(struct {
		Version          int          `json:"version"`
		Binding          binding      `json:"binding"`
		Root             rootIdentity `json:"root"`
		SandboxBootID    string       `json:"sandboxBootId"`
		MetadataIdentity string       `json:"metadataIdentity"`
		Branch           string       `json:"branch"`
		TipSHA           string       `json:"tipSha"`
	}{1, input.Binding, input.ExpectedRoot, input.ExpectedBootID, input.Metadata.Identity, input.WorkingBranch, tip})
}

func readProtectedGitRecord(directory *os.File, device uint64, components ...string) (_ string, failure error) {
	parent, err := syscall.Dup(int(directory.Fd()))
	if err != nil {
		return "", err
	}
	syscall.CloseOnExec(parent)
	defer func() {
		if syscall.Close(parent) != nil {
			failure = errors.New("git_record_close_unconfirmed")
		}
	}()
	for i, component := range components {
		flags := syscall.O_RDONLY | syscall.O_NOFOLLOW | syscall.O_CLOEXEC | syscall.O_NONBLOCK
		leaf := i == len(components)-1
		if leaf {
			// Pin first. Opening a special file must not be part of validation.
			flags = 0x200000 /* O_PATH */ | syscall.O_NOFOLLOW | syscall.O_CLOEXEC
		} else {
			flags |= syscall.O_DIRECTORY
		}
		next, openErr := syscall.Openat(parent, component, flags, 0)
		if openErr != nil {
			return "", openErr
		}
		closeErr := syscall.Close(parent)
		parent = next
		if closeErr != nil {
			return "", closeErr
		}
		var stat syscall.Stat_t
		if syscall.Fstat(parent, &stat) != nil || uint64(stat.Dev) != device || stat.Uid != 0 || stat.Mode&0022 != 0 ||
			(leaf && (stat.Mode&syscall.S_IFMT != syscall.S_IFREG || stat.Nlink != 1)) {
			return "", errors.New("git_record_unprotected")
		}
	}
	reader, err := syscall.Open(fmt.Sprintf("/proc/self/fd/%d", parent), syscall.O_RDONLY|syscall.O_CLOEXEC|syscall.O_NONBLOCK, 0)
	if err != nil {
		return "", err
	}
	defer func() {
		if syscall.Close(reader) != nil {
			failure = errors.New("git_record_close_unconfirmed")
		}
	}()
	var data [513]byte
	offset := 0
	for offset < len(data) {
		n, err := syscall.Read(reader, data[offset:])
		if err == syscall.EINTR {
			continue
		}
		if err != nil {
			return "", err
		}
		if n == 0 {
			return string(data[:offset]), nil
		}
		offset += n
	}
	return "", errors.New("git_record_too_large")
}
